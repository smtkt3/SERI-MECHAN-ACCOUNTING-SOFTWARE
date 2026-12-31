'use client';

import { useState } from 'react';
import { parse } from 'papaparse';
import { Button } from '@erp/ui/button';
import { normalizeBusinessInput } from '@/shared/business-input';
import { ticketSaleDraftSchema, type TicketSaleDraft } from '@erp/contracts';
import { ticketLimit } from './ticket-count';
import { parseFinancialDecimal } from '@erp/financial-math';

type Line = TicketSaleDraft['lines'][number];
const fields = [
  'passenger',
  'category',
  'issuer',
  'carrier',
  'flight',
  'ticketNumber',
  'sell',
  'cost',
  'supplierTax',
] as const;
const labels = [
  'Passenger',
  'Category',
  'Issuer',
  'Carrier',
  'Flight',
  'Ticket number',
  'Selling',
  'Supplier cost',
  'Supplier tax',
];

export function PasteTickets({
  existing,
  group,
  append,
  open,
  panelId,
  close,
}: {
  open: boolean;
  panelId: string;
  close: () => void;
  group?: boolean;
  existing: readonly Line[];
  append: (rows: Line[]) => void;
}) {
  const [input, setInput] = useState('');
  const [errors, setErrors] = useState<string[]>([]);

  function importRows() {
    if (!input.trim()) return;
    try {
      const inputRows = parse<string[]>(input.replace(/^\uFEFF/, ''), { delimiter: '\t' });
      const problems = inputRows.errors.map(
        (error) =>
          'Row ' + String((error.row ?? 0) + 1) + ' — check the pasted columns and quotes.',
      );
      const tickets = new Set(existing.map((line) => line.ticketNumber));
      const rows: Line[] = [];
      for (const [index, cells] of inputRows.data.entries()) {
        if (cells.every((cell) => !cell.trim())) continue;
        if (
          index === 0 &&
          labels.every((label, i) => cells[i]?.trim().toLowerCase() === label.toLowerCase())
        )
          continue;
        const rowLabel = 'Row ' + String(index + 1) + ' — ';
        if (cells.length !== fields.length) {
          problems.push(rowLabel + 'Paste all nine columns, with an empty Flight cell if unknown.');
          continue;
        }
        const candidate = Object.fromEntries(fields.map((key, i) => [key, cells[i]?.trim() ?? '']));
        candidate.passenger = normalizeBusinessInput('Passenger', candidate.passenger ?? '', true);
        if (candidate.ticketNumber && /^[0-9 -]+$/.test(candidate.ticketNumber))
          candidate.ticketNumber = candidate.ticketNumber.replace(/[ -]/g, '');
        candidate.category = (candidate.category ?? '').toLowerCase();
        if (!candidate.flight) delete candidate.flight;
        for (const key of ['sell', 'cost', 'supplierTax'] as const) {
          const amount = candidate[key] ?? '';
          if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,4})?$/.test(amount))
            candidate[key] = amount.replaceAll(',', '');
        }
        const parsed = ticketSaleDraftSchema.shape.lines.element.safeParse(candidate);
        if (!parsed.success) {
          problems.push(
            ...parsed.error.issues.map(
              (issue) => rowLabel + String(issue.path[0] ?? 'Ticket') + ' · ' + issue.message,
            ),
          );
          continue;
        }
        const key = parsed.data.ticketNumber;
        if (tickets.has(key)) problems.push(rowLabel + 'This ticket number is already present.');
        tickets.add(key);
        if (parseFinancialDecimal(parsed.data.supplierTax).greaterThan(parsed.data.cost))
          problems.push(rowLabel + 'Supplier tax exceeds the supplier cost.');
        rows.push(parsed.data);
      }
      if (!rows.length && !problems.length) problems.push('Paste at least one ticket row.');
      if (existing.length + rows.length > ticketLimit(Boolean(group)))
        problems.push(
          group
            ? 'A group allows up to ' + String(ticketLimit(true)) + ' tickets.'
            : 'Choose Group to paste more than 9 tickets on this receipt.',
        );
      setErrors(problems);
      if (problems.length) return;
      append(rows);
      setInput('');
      close();
    } catch {
      setErrors(['Could not read the pasted spreadsheet. Check the cell values and try again.']);
    }
  }

  if (!open) return null;
  return (
    <div id={panelId} className="ticket-paste ticket-inset">
      <div className="stack">
        <p className="muted">
          Copy these Excel columns in order. Use Adult, Child or Infant for category. Format ticket
          numbers as text to keep leading zeroes.
        </p>
        <p className="ticket-paste-columns">{labels.join(' · ')}</p>
        <label>
          Spreadsheet rows
          <textarea
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setErrors([]);
            }}
          />
        </label>
        {errors.length > 0 && (
          <div role="alert">
            <strong>Check pasted rows</strong>
            <ul>
              {errors.slice(0, 30).map((error, index) => (
                <li key={index}>{error}</li>
              ))}
            </ul>
            {errors.length > 30 && <p>{errors.length - 30} more errors</p>}
          </div>
        )}
        <div>
          <Button disabled={!input.trim()} onClick={importRows}>
            Validate and add rows
          </Button>
        </div>
      </div>
    </div>
  );
}
