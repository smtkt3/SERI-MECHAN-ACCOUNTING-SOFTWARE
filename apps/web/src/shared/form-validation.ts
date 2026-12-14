// Shared inline feedback for native constraint failures and structured field issues.
export interface FormIssue {
  field?: string | readonly PropertyKey[];
  message?: string;
}

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
interface Feedback {
  message: HTMLSpanElement;
  invalid: string | null;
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

function controls(form: HTMLFormElement) {
  return Array.from(form.elements).filter(isControl);
}

function clear(control: Control) {
  const current = messages.get(control);
  if (!current) return;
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
  if (current) {
    current.message.textContent = text;
    return;
  }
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
  messages.set(control, { message, invalid: control.getAttribute('aria-invalid') });
  const descriptions = control.getAttribute('aria-describedby');
  control.setAttribute(
    'aria-describedby',
    descriptions ? descriptions + ' ' + message.id : message.id,
  );
  control.setAttribute('aria-invalid', 'true');
}

function focusField(control: Control) {
  if (control.disabled || !control.isConnected) return;
  const disclosure = control.closest('details');
  if (disclosure) disclosure.open = true;
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function fieldKey(field: NonNullable<FormIssue['field']>) {
  const value = typeof field === 'string' ? field : field.map(String).join('.');
  return value.replace(/^(?:body\.)?(?:draft\.|collectionPlan\.)?/, '');
}

export function showFormIssues(form: HTMLFormElement, issues: readonly FormIssue[]) {
  const inputs = controls(form);
  const visible = new Map<Control, string[]>();
  const remaining: FormIssue[] = [];
  for (const issue of issues) {
    const key = issue.field === undefined ? '' : fieldKey(issue.field);
    const field =
      key &&
      inputs.find(
        (control) =>
          !control.disabled &&
          control.type !== 'hidden' &&
          (control.dataset.validationField === key || control.name === key || control.id === key),
      );
    if (!field || !issue.message) {
      remaining.push(issue);
      continue;
    }
    const texts = visible.get(field) ?? [];
    if (!texts.includes(issue.message)) texts.push(issue.message);
    visible.set(field, texts);
  }
  for (const [control, texts] of visible) show(control, texts.join(' '));
  const first = inputs.find((input) => visible.has(input));
  if (first)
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
    const form = event.target.form;
    if (!form) return;
    clear(event.target);
    revisions.set(form, (revisions.get(form) ?? 0) + 1);
  };
  const invalid = (event: Event) => {
    const control = event.target;
    if (!isControl(control) || !control.form || !control.validationMessage) return;
    event.preventDefault();
    show(
      control,
      control.validity.valueMissing ? 'This field is required.' : control.validationMessage,
    );
    const form = control.form;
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
