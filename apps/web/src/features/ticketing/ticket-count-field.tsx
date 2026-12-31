'use client';
import { useId, useState, type Ref } from 'react';
import { countRequest, ticketLimit } from './ticket-count';

// Commit on blur or Enter so typing “120” never first removes all but one ticket.
export function TicketCount({
  count,
  group,
  locked,
  inputRef,
  resize,
}: {
  count: number;
  group: boolean;
  locked: boolean;
  inputRef: Ref<HTMLInputElement>;
  resize: (count: number) => void;
}) {
  const [value, setValue] = useState(String(count));
  const help = useId();
  const requested = countRequest(value, group);
  const invalid = !locked && requested === undefined;
  const limit = ticketLimit(group);
  return (
    <label>
      Tickets
      <input
        ref={inputRef}
        aria-label="Ticket count"
        type="number"
        inputMode="numeric"
        min={1}
        max={limit}
        readOnly={locked}
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? help : undefined}
        title={
          locked
            ? 'Ticket count is fixed on this receipt.'
            : 'Enter 1 to ' + String(limit) + ' tickets.'
        }
        onFocus={(event) => {
          event.currentTarget.select();
        }}
        onChange={(event) => {
          setValue(event.target.value);
        }}
        onBlur={() => {
          if (locked || requested === undefined || requested === count) return;
          setValue(String(count));
          resize(requested);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Enter') event.currentTarget.blur();
            else setValue(String(count));
          }
        }}
      />
      {invalid && (
        <small role="alert" id={help}>
          Enter 1 to {limit}.
        </small>
      )}
    </label>
  );
}
