'use client';

import { useEffect, useRef, type ComponentPropsWithRef } from 'react';
import { DecimalInput } from './decimal-input';
import { accountingDay } from './format';
import './date-input.css';

type Props = ComponentPropsWithRef<'input'>;

export function DateInput({ type = 'date', ...props }: Props) {
  if (type === 'text' && props.inputMode === 'decimal') return <DecimalInput {...props} />;
  if (type !== 'date') return <input type={type} {...props} />;
  return <CalendarInput {...props} />;
}

function CalendarInput(props: Props) {
  const caption = useRef<HTMLSpanElement>(null);
  const controlled = props.value !== undefined;
  const initial = String(props.value ?? props.defaultValue ?? '');

  useEffect(() => {
    if (controlled) return;
    const text = caption.current;
    const field = text?.previousElementSibling;
    if (!text || !(field instanceof HTMLInputElement)) return;
    // Some existing forms use browser-owned values, including native form.reset().
    const sync = () => {
      text.dataset.caption = accountingDay(field.value) || 'DD MMM YYYY';
    };
    const afterReset = () => {
      queueMicrotask(sync);
    };
    sync();
    field.addEventListener('input', sync);
    field.addEventListener('change', sync);
    field.addEventListener('blur', sync);
    const form = field.form;
    form?.addEventListener('reset', afterReset);
    return () => {
      field.removeEventListener('input', sync);
      field.removeEventListener('change', sync);
      field.removeEventListener('blur', sync);
      form?.removeEventListener('reset', afterReset);
    };
  }, [controlled, props.defaultValue]);

  return (
    <span className="accounting-date-control">
      <input type="date" {...props} />
      <span
        ref={caption}
        aria-hidden="true"
        className="accounting-date-caption"
        data-caption={accountingDay(initial) || 'DD MMM YYYY'}
      />
    </span>
  );
}
