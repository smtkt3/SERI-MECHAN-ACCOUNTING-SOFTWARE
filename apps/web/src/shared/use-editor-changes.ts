'use client';

import { useLayoutEffect, useMemo } from 'react';

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function valueOf(field: Field) {
  if (field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio'))
    return field.checked;
  // SearchSelect displays whatever the user types, but only its selected ID is saved.
  return field.dataset.selectedValue ?? field.value;
}

function isEditorField(field: Element): field is Field {
  return (
    (field instanceof HTMLSelectElement ||
      (field instanceof HTMLInputElement &&
        !field.readOnly &&
        field.type !== 'hidden' &&
        field.type !== 'search') ||
      (field instanceof HTMLTextAreaElement && !field.readOnly)) &&
    !field.hasAttribute('data-filter')
  );
}

export function confirmDiscardEdits(changed: boolean) {
  return !changed || window.confirm('Discard your unsaved changes?');
}

/** One guard per page. Only the attached editors participate in the company navigation guard. */
export function useEditorChanges(dirty: (changed: boolean) => void) {
  const guard = useMemo(() => {
    const editors = new Set<HTMLFormElement>();
    const initial = new WeakMap<Field, string | boolean>();
    const changes = new Set<string>();

    function sync() {
      changes.clear();
      for (const form of editors) {
        const name = form.dataset.editor ?? 'main';
        for (const field of Array.from(form.elements)) {
          if (!isEditorField(field) || (!initial.has(field) && field.matches(':disabled')))
            continue;
          const value = valueOf(field);
          if (!initial.has(field)) initial.set(field, value);
          else if (initial.get(field) !== value) changes.add(name);
        }
      }
      dirty(changes.size > 0);
    }

    function attach(form: HTMLFormElement | null) {
      if (!form) return;
      editors.add(form);
      sync();
      return () => {
        editors.delete(form);
        sync();
      };
    }

    // Wait for controlled changes, including combobox selection and native reset, to commit.
    const afterChange = () => {
      queueMicrotask(sync);
    };
    function bind(name = 'main') {
      return {
        'data-editor': name,
        ref: attach,
        onChange: afterChange,
        onInput: afterChange,
        onReset: afterChange,
      };
    }

    return {
      bind,
      sync,
      canReplace: (...names: string[]) =>
        confirmDiscardEdits(
          names.length ? names.some((name) => changes.has(name)) : changes.size > 0,
        ),
    };
  }, [dirty]);

  // Capture asynchronously mounted profile fields and recheck controlled values after save.
  useLayoutEffect(guard.sync);
  return guard;
}
