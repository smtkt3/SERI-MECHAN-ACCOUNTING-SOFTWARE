'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SearchSelect } from './search-select';

interface Choice {
  field: HTMLSelectElement;
  term: string;
  serial: number;
}

// Keep the native element as the owner of form state, validation and submission.
// Mount one temporary combobox directly over it only on explicit activation.
export function ChoiceSearch() {
  const [choice, setChoice] = useState<Choice>();
  useEffect(() => {
    let serial = 0;
    function activate(event: MouseEvent | KeyboardEvent) {
      const field = event.target;
      if (
        !(field instanceof HTMLSelectElement) ||
        event.defaultPrevented ||
        field.multiple ||
        field.size > 1 ||
        field.matches(':disabled') ||
        !field.closest('.shell') ||
        !field.options.length
      )
        return;
      let term = '';
      if (event instanceof KeyboardEvent) {
        if (event.isComposing || event.ctrlKey || event.metaKey) return;
        if (event.key.length === 1 && !event.altKey) term = event.key.trim();
        else if (!(event.altKey && event.key === 'ArrowDown') && event.key !== 'Enter') return;
      } else if (event.button !== 0) return;
      event.preventDefault();
      setChoice({ field, term, serial: ++serial });
    }
    document.addEventListener('mousedown', activate);
    document.addEventListener('keydown', activate);
    return () => {
      document.removeEventListener('mousedown', activate);
      document.removeEventListener('keydown', activate);
    };
  }, []);
  if (!choice) return null;
  return createPortal(
    <ChoiceOverlay
      key={choice.serial}
      choice={choice}
      close={() => {
        setChoice(undefined);
      }}
    />,
    choice.field.closest('dialog[open]') ?? document.body,
  );
}

function ChoiceOverlay({ choice, close }: { choice: Choice; close: () => void }) {
  const { field, term } = choice;
  const wrapper = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState(0);
  useLayoutEffect(() => {
    const anchor = wrapper.current;
    if (!anchor) return;
    function position() {
      if (!anchor) return;
      const box = field.getBoundingClientRect();
      if (
        !field.isConnected ||
        field.matches(':disabled') ||
        !box.width ||
        box.bottom <= 0 ||
        box.top >= window.innerHeight
      ) {
        close();
        return;
      }
      Object.assign(anchor.style, {
        left: String(box.left) + 'px',
        top: String(box.top) + 'px',
        width: String(box.width) + 'px',
        height: String(box.height) + 'px',
      });
    }
    position();
    const input = anchor.querySelector('input');
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(term.length, term.length);
    const resize = new ResizeObserver(position);
    resize.observe(field);
    const options = new MutationObserver(() => {
      position();
      setVersion((value) => value + 1);
    });
    options.observe(field, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      resize.disconnect();
      options.disconnect();
    };
  }, [field, term, close]);
  const label =
    field.getAttribute('aria-label') ??
    Array.from(field.labels)
      .flatMap((el) => Array.from(el.childNodes))
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join(' ')
      .trim();
  return (
    <div className="choice-overlay" ref={wrapper} data-revision={version}>
      <SearchSelect
        initialSearch={term}
        label={label || 'Options'}
        ariaLabel={label ? 'Search ' + label : 'Search options'}
        value={String(field.selectedIndex)}
        allowClear={false}
        options={Array.from(field.options)
          .filter((option) => !option.hidden)
          .map((option) => ({
            id: String(option.index),
            label: option.label,
            disabled: option.matches(':disabled'),
            group: option.closest('optgroup')?.label,
          }))}
        onSelect={(key) => {
          const index = Number(key);
          const option = field.options[index];
          if (
            !option ||
            option.matches(':disabled') ||
            field.matches(':disabled') ||
            !field.isConnected
          )
            return;
          if (field.selectedIndex !== index) {
            field.selectedIndex = index;
            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }}
        onDismiss={() => {
          if (wrapper.current?.contains(document.activeElement))
            field.focus({ preventScroll: true });
          close();
        }}
      />
    </div>
  );
}
