'use client';

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import {
  clearFieldIssue,
  fieldKey,
  showFormIssues,
  type FormIssue,
} from '@/shared/form-validation';

export const duplicateTicketMessage = 'Duplicate ticket number. Enter a unique number.';
function lineOf(issue: FormIssue) {
  const match = /^lines\.(\d+)\./.exec(fieldKey(issue.field ?? ''));
  return match?.[1] ? parseInt(match[1], 10) : undefined;
}

// Only the current ticket page is mounted. Retain the errors for other pages
// until their fields are edited, the ticket list changes, or the form is resubmitted.
export function useReceiptIssues(
  ref: RefObject<HTMLFormElement | null>,
  page: number,
  size: number,
  tickets: readonly { ticketNumber: string }[],
  select: (page: number) => void,
  warn: (messages: string[]) => void,
) {
  const count = tickets.length;
  const rows = useRef<FormIssue[]>([]);
  const pending = useRef<FormIssue[] | undefined>(undefined);
  const display = useCallback(
    (issues: FormIssue[], current: number, focus: boolean) => {
      const form = ref.current;
      if (!form) return;
      const active = issues.filter((issue) => {
        const index = lineOf(issue);
        return index === undefined || Math.floor(index / size) === current;
      });
      const unmatched = showFormIssues(form, active, focus);
      if (focus) warn([...new Set(unmatched.flatMap((i) => (i.message ? [i.message] : [])))]);
    },
    [ref, size, warn],
  );

  const report = useCallback(
    (issues: FormIssue[]) => {
      const unique = new Map<string, FormIssue>();
      for (const issue of issues) {
        const key = fieldKey(issue.field ?? '') || (issue.message ?? '');
        if (!unique.has(key)) unique.set(key, issue);
      }
      const all = [...unique.values()];
      rows.current = all.filter((i) => lineOf(i) !== undefined);
      const line = rows.current.reduce((min, i) => Math.min(min, lineOf(i) ?? count), count);
      const target = line < count ? Math.floor(line / size) : page;
      if (target !== page) {
        pending.current = all;
        select(target);
      } else display(all, page, true);
    },
    [count, display, page, select, size],
  );

  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    const reset = () => {
      rows.current = [];
      pending.current = undefined;
    };
    reset();
    const edited = (e: Event) => {
      const key = e.target instanceof HTMLElement ? e.target.dataset.validationField : undefined;
      if (key?.startsWith('lines.'))
        rows.current = rows.current.filter((i) => fieldKey(i.field ?? '') !== key);
    };
    form.addEventListener('submit', reset, true);
    form.addEventListener('input', edited, true);
    return () => {
      form.removeEventListener('submit', reset, true);
      form.removeEventListener('input', edited, true);
    };
  }, [ref, count]);
  useEffect(() => {
    const form = ref.current;
    if (!form || !rows.current.some((i) => i.message === duplicateTicketMessage)) return;
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const { ticketNumber } of tickets) {
      if (ticketNumber && seen.has(ticketNumber)) repeated.add(ticketNumber);
      seen.add(ticketNumber);
    }
    rows.current = rows.current.filter((i) => {
      if (i.message !== duplicateTicketMessage) return true;
      const n = lineOf(i);
      if (n === undefined || repeated.has(tickets[n]?.ticketNumber ?? '')) return true;
      const control = form.querySelector<HTMLInputElement>(
        '[data-validation-field="lines.' + String(n) + '.ticketNumber"]',
      );
      if (control) clearFieldIssue(control);
      return false;
    });
  }, [tickets, ref]);
  useEffect(() => {
    const issues = pending.current;
    pending.current = undefined;
    if (issues)
      requestAnimationFrame(() => {
        display(issues, page, true);
      });
    else if (rows.current.length) display(rows.current, page, false);
  }, [display, page]);

  useEffect(() => {
    const form = ref.current;
    if (!form) return;
    const handle = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const issues = event.detail as FormIssue[];
      if (!issues.some((i) => (lineOf(i) ?? count) < count)) return;
      event.preventDefault();
      report(issues);
    };
    form.addEventListener('erp:field-errors', handle);
    return () => {
      form.removeEventListener('erp:field-errors', handle);
    };
  }, [count, ref, report]);
  return report;
}
