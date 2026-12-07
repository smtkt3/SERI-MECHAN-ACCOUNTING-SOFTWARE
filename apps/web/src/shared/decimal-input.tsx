'use client';

import type { ComponentPropsWithRef } from 'react';
import { ungroupDecimal } from './format';

/** Keep the form value an exact decimal string, including all entered fractional digits. */
export function DecimalInput({ onChange, maxLength, ...props }: ComponentPropsWithRef<'input'>) {
  // Native maxlength truncates pasted thousands separators before onChange can remove them.
  // Validate the length of the actual decimal value and keep an overlong entry visible for correction.
  const length = maxLength === undefined ? '' : '(?=.{0,' + String(maxLength) + '}$)';
  const decimal = props.pattern ?? '-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?';
  return (
    <input
      {...props}
      pattern={length + decimal}
      title={props.title ?? 'Enter digits and a decimal point, for example 1234.50.'}
      type="text"
      inputMode="decimal"
      onChange={(event) => {
        const field = event.currentTarget;
        const value = ungroupDecimal(field.value);
        if (value !== field.value) field.value = value;
        onChange?.(event);
      }}
    />
  );
}
