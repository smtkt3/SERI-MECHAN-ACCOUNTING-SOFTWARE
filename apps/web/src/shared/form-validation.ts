// Shared inline feedback for native constraint failures and structured field issues.
import { playFeedback } from './sound-feedback';
export interface FormIssue {
  field?: string | readonly PropertyKey[];
  message?: string;
}

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
interface Feedback {
  message: HTMLSpanElement;
  invalid: string | null;
  selection?: MutationObserver;
}
interface Submission {
  form: HTMLFormElement;
  revision: number;
}

const messages = new WeakMap<Control, Feedback>();
const revisions = new WeakMap<HTMLFormElement, number>();
const pending = new WeakMap<HTMLFormElement, number>();
let submitting: Submission | undefined;
let nextId = 0;

function isControl(target: unknown): target is Control {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
  );
}

function controls(form: HTMLElement) {
  return form instanceof HTMLFormElement
    ? Array.from(form.elements).filter(isControl)
    : Array.from(form.querySelectorAll('input, select, textarea')).filter(isControl);
}

export function clearFormIssues(form: HTMLElement) {
  controls(form).forEach(clear);
}

export { clear as clearFieldIssue };
function clear(control: Control) {
  const current = messages.get(control);
  if (!current) return;
  current.selection?.disconnect();
  current.message.remove();
  const descriptions = (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter((id) => id && id !== current.message.id);
  if (descriptions.length) control.setAttribute('aria-describedby', descriptions.join(' '));
  else control.removeAttribute('aria-describedby');
  if (current.invalid === null) control.removeAttribute('aria-invalid');
  else control.setAttribute('aria-invalid', current.invalid);
  messages.delete(control);
}

function show(control: Control, text: string) {
  const current = messages.get(control);
  if (current?.message.isConnected) {
    current.message.textContent = text;
    return;
  }
  if (current) clear(control);
  const message = document.createElement('span');
  message.className = 'field-error inline-field-error';
  message.id = 'inline-field-error-' + String(++nextId);
  message.setAttribute('role', 'alert');
  message.textContent = text;
  const label = control.closest('label');
  const anchor =
    control.closest('.readable-choice, .accounting-date-control, [data-choice-control]') ?? control;
  if (label) label.appendChild(message);
  else anchor.after(message);
  const feedback: Feedback = { message, invalid: control.getAttribute('aria-invalid') };
  // A route selection can populate its carrier or branch without firing input on that field.
  if (control.dataset.selectedValue === '') {
    feedback.selection = new MutationObserver(() => {
      if (control.dataset.selectedValue) clear(control);
    });
    feedback.selection.observe(control, {
      attributes: true,
      attributeFilter: ['data-selected-value'],
    });
  }
  messages.set(control, feedback);
  const descriptions = control.getAttribute('aria-describedby');
  control.setAttribute(
    'aria-describedby',
    descriptions ? descriptions + ' ' + message.id : message.id,
  );
  control.setAttribute('aria-invalid', 'true');
}

function focusField(control: Control) {
  if (control.disabled || !control.isConnected) return;
  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
}

export function fieldKey(field: NonNullable<FormIssue['field']>) {
  const value = typeof field === 'string' ? field : field.map(String).join('.');
  return value
    .replace(/\[(\d+)\]/g, '.$1')
    .replace(/^(?:body\.)?(?:draft\.|collectionPlan\.)?/, '');
}

export function showFormIssues(form: HTMLElement, issues: readonly FormIssue[], focus = true) {
  if (focus && issues.length) playFeedback('validation');
  const inputs = controls(form);
  // Prefer an explicit schema path over a generated DOM id or a repeated display name.
  const fields = new Map<string, Control>();
  for (const keyType of ['field', 'name', 'id'] as const)
    for (const control of inputs) {
      if (
        control.type === 'hidden' ||
        (control.matches(':disabled') && !control.dataset.validationField)
      )
        continue;
      const key =
        keyType === 'field'
          ? (control.dataset.validationField ??
            control.closest<HTMLElement>('[data-field]')?.dataset.field)
          : control[keyType];
      if (!key) continue;
      const scope =
        control.closest<HTMLElement>('[data-validation-scope]')?.dataset.validationScope;
      const path = fieldKey(scope ? scope + '.' + key : key);
      const previous = fields.get(path);
      if (!previous || (previous.matches(':disabled') && !control.matches(':disabled')))
        fields.set(path, control);
    }
  const visible = new Map<Control, string[]>();
  const remaining: FormIssue[] = [];
  for (const issue of issues) {
    const key = issue.field === undefined ? '' : fieldKey(issue.field);
    const field = fields.get(key);
    if (!field || !issue.message) {
      remaining.push(issue);
      continue;
    }
    const texts = visible.get(field) ?? [];
    if (!texts.includes(issue.message)) texts.push(issue.message);
    visible.set(field, texts);
  }
  for (const [control, texts] of visible) show(control, texts.join(' '));
  const first = inputs.find((input) => visible.has(input) && !input.matches(':disabled'));
  if (first && focus)
    requestAnimationFrame(() => {
      if (messages.has(first)) focusField(first);
    });
  return remaining;
}

export function unmatchedSchemaMessage(
  form: HTMLFormElement,
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  fields: Record<string, string> = {},
) {
  return showFormIssues(
    form,
    issues.map((issue) => ({
      field: fields[issue.path.map(String).join('.')] ?? issue.path,
      message: issue.message,
    })),
  )
    .map((issue) => issue.message)
    .filter(Boolean)
    .join(' ');
}

export function currentFormSubmission() {
  return submitting;
}

// Tie the lock to the actual request lifetime. Local validation failures,
// filtering and retrying a failed save must never leave the form locked.
export function beginSubmissionRequest() {
  const form = submitting?.form;
  if (!form) return;
  pending.set(form, (pending.get(form) ?? 0) + 1);
  form.dataset.submitting = 'true';
  return () => {
    const remaining = (pending.get(form) ?? 1) - 1;
    if (remaining) pending.set(form, remaining);
    else {
      pending.delete(form);
      delete form.dataset.submitting;
    }
  };
}

export function showSubmissionIssues(origin: Submission, issues: readonly FormIssue[]) {
  if (!origin.form.isConnected || revisions.get(origin.form) !== origin.revision) return issues;
  const event = new CustomEvent('erp:field-errors', { detail: issues, cancelable: true });
  if (!origin.form.dispatchEvent(event)) return [];
  return showFormIssues(origin.form, issues);
}

export function attachFormValidation() {
  const nativeFocus = new WeakSet<HTMLFormElement>();
  const start = (event: Event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (pending.has(form)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    controls(form).forEach(clear);
    const revision = (revisions.get(form) ?? 0) + 1;
    revisions.set(form, revision);
    const submission = { form, revision };
    submitting = submission;
    setTimeout(() => {
      if (submitting === submission) submitting = undefined;
    }, 0);
  };
  const edited = (event: Event) => {
    if (!isControl(event.target)) return;
    const control = event.target;
    const form = control.form;
    if (messages.has(control)) {
      // React renders controlled values and combobox selections after the input event.
      const previous = messages.get(control);
      const selected = control.dataset.selectedValue;
      requestAnimationFrame(() => {
        if (messages.get(control) !== previous || !control.isConnected) return;
        if (selected !== undefined && selected === control.dataset.selectedValue && !selected)
          return;
        if (control.willValidate && !control.validity.valid) {
          show(
            control,
            control.validity.valueMissing ? 'This field is required.' : control.validationMessage,
          );
        } else clear(control);
      });
    }
    if (!form) return;
    revisions.set(form, (revisions.get(form) ?? 0) + 1);
  };
  const invalid = (event: Event) => {
    const control = event.target;
    if (!isControl(control) || !control.validationMessage) return;
    playFeedback('validation');
    event.preventDefault();
    show(
      control,
      control.validity.valueMissing ? 'This field is required.' : control.validationMessage,
    );
    const form = control.form;
    if (!form) {
      focusField(control);
      return;
    }
    if (nativeFocus.has(form)) return;
    nativeFocus.add(form);
    requestAnimationFrame(() => {
      nativeFocus.delete(form);
      if (messages.has(control)) focusField(control);
    });
  };
  const reset = (event: Event) => {
    if (event.target instanceof HTMLFormElement) {
      controls(event.target).forEach(clear);
      revisions.set(event.target, (revisions.get(event.target) ?? 0) + 1);
    }
  };
  document.addEventListener('submit', start, true);
  document.addEventListener('input', edited, true);
  document.addEventListener('change', edited, true);
  document.addEventListener('invalid', invalid, true);
  document.addEventListener('reset', reset, true);
  return () => {
    document.removeEventListener('submit', start, true);
    document.removeEventListener('input', edited, true);
    document.removeEventListener('change', edited, true);
    document.removeEventListener('invalid', invalid, true);
    document.removeEventListener('reset', reset, true);
  };
}
