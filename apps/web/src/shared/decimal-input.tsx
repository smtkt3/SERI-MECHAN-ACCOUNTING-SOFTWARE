'use client';

import { useState, type ComponentPropsWithRef } from 'react';
import { displayAmount, ungroupDecimal } from './format';

/** Keep the form value an exact decimal string, including all entered fractional digits. */
export function DecimalInput({ onChange, maxLength, ...props }: ComponentPropsWithRef<'input'>) {
  // Native maxlength truncates pasted thousands separators before onChange can remove them.
  // Validate the length of the actual decimal value and keep an overlong entry visible for correction.
  const length = maxLength === undefined ? '' : '(?=.{0,' + String(maxLength) + '}$)';
  const decimal = props.pattern ?? '-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?';
  const [editing, setEditing] = useState(false);
  const raw = props.value;
  const numeric = typeof raw === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw);
  // A named control may participate in FormData. Never replace its submitted value.
  const money =
    numeric &&
    (raw.split('.')[1]?.length ?? 0) <= 4 &&
    (!props.name || !/[^0]/.test(raw.split('.')[1]?.slice(2) ?? '')) &&
    (!props.pattern || props.pattern.includes('[.]')) &&
    !/rate|percent|quantity|ratio|%/i.test(props['aria-label'] ?? '');
  return (
    <input
      {...props}
      {...(money && {
        // An immediate select-all/paste must not race a focus-time change
        // from the displayed amount back to a four-place storage string.
        value: editing && !props.readOnly ? raw : displayAmount(raw),
      })}
      onBlur={(e) => {
        setEditing(false);
        props.onBlur?.(e);
      }}
      pattern={length + decimal}
      title={props.title ?? 'Enter digits and a decimal point, for example 1234.50.'}
      type="text"
      inputMode="decimal"
      onChange={(event) => {
        setEditing(true);
        const field = event.currentTarget;
        const value = ungroupDecimal(field.value);
        if (value !== field.value) field.value = value;
        onChange?.(event);
      }}
    />
  );
}
