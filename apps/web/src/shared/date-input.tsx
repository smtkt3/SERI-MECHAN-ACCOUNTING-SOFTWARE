'use client';
import { edition } from './edition';

import { CalendarDays } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ComponentPropsWithRef } from 'react';
import { DecimalInput } from './decimal-input';
import { DatePicker } from './date-picker';
import { accountingDay, localDay } from './format';
import './date-input.css';

type Props = ComponentPropsWithRef<'input'> & { timeZone?: string };
type CalendarType = 'date' | 'month' | 'datetime-local';

function isCalendarType(value: string): value is CalendarType {
  return value === 'date' || value === 'month' || value === 'datetime-local';
}

function captionFor(value: string, type: CalendarType) {
  if (!value) {
    if (type === 'month') return 'MMM YYYY';
    return type === 'date' ? 'DD MMM YYYY' : 'DD MMM YYYY, HH:MM';
  }
  if (type === 'month') return accountingDay(value + '-01').slice(3);
  if (type === 'datetime-local') return accountingDay(value.slice(0, 10)) + ', ' + value.slice(11);
  return accountingDay(value);
}

export function DateInput({ type = 'date', timeZone = edition.timezone, ...props }: Props) {
  if (type === 'text' && props.inputMode === 'decimal') return <DecimalInput {...props} />;
  if (isCalendarType(type)) {
    return <CalendarInput {...props} type={type} timeZone={timeZone} />;
  }
  return <input type={type} {...props} />;
}

function CalendarInput({
  type,
  timeZone,
  ref,
  onKeyDown,
  ...props
}: Props & { type: CalendarType; timeZone: string }) {
  const caption = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [today, setToday] = useState('');
  const controlled = props.value !== undefined;
  const initial = String(props.value ?? props.defaultValue ?? '');
  const open = Boolean(today && !props.disabled && !props.readOnly);
  const attachInput = useCallback(
    (field: HTMLInputElement | null) => {
      input.current = field;
      if (typeof ref === 'function') return ref(field);
      if (ref) ref.current = field;
    },
    [ref],
  );

  useEffect(() => {
    if (controlled) return;
    const text = caption.current;
    const field = input.current;
    if (!field || !text) return;
    // Some forms use native values, including browser-managed resets.
    const sync = () => {
      text.dataset.caption = captionFor(field.value, type);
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
  }, [controlled, props.defaultValue, type]);

  function toggle() {
    if (props.disabled || props.readOnly || typeof HTMLElement.prototype.showPopover !== 'function')
      return;
    setToday(open ? '' : localDay(timeZone));
  }

  function choose(value: string) {
    const field = input.current;
    if (!field) return;
    if (field.value !== value) {
      // Use the native setter so React observes the change just like a typed edit.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setToday('');
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <span className="accounting-date-control">
      <input
        type={type}
        {...props}
        ref={attachInput}
        aria-keyshortcuts={props.readOnly || props.disabled ? undefined : 'Alt+ArrowDown'}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (
            !event.defaultPrevented &&
            !props.readOnly &&
            !props.disabled &&
            event.altKey &&
            event.key === 'ArrowDown' &&
            typeof HTMLElement.prototype.showPopover === 'function'
          ) {
            event.preventDefault();
            toggle();
          }
        }}
      />
      <span
        ref={caption}
        aria-hidden="true"
        className="accounting-date-caption"
        data-caption={captionFor(initial, type)}
      />
      {!props.readOnly && !props.disabled && (
        <button
          ref={trigger}
          type="button"
          className="accounting-date-trigger"
          aria-label={type === 'month' ? 'Open month picker' : 'Open calendar'}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={toggle}
        >
          <CalendarDays size={16} aria-hidden="true" />
        </button>
      )}
      {open && input.current && trigger.current && (
        <DatePicker
          id={id}
          field={input.current}
          trigger={trigger.current}
          today={today}
          onChoose={choose}
          onClose={() => {
            setToday('');
          }}
        />
      )}
    </span>
  );
}
