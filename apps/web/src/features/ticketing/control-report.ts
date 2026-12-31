import type { DebtAccountBalance, DebtCoverage, TicketDashboard } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { exact } from '@/shared/format';

export type AccountFilter = 'all' | 'differences' | 'unclassified';

const amount = (value: string) =>
  parseFinancialDecimal(value, {
    name: 'Report balance',
    precision: 80,
    scale: 10,
    maxIntegerDigits: 70,
    allowNegative: true,
    allowZero: true,
  });

// A rounded zero can hide a genuine reconciliation exception.
export function controlAmount(value: string | null) {
  if (value === null) return 'Unavailable';
  const label = exact(value);
  if (label === '0.00' && !amount(value).isZero())
    return value.startsWith('-') ? '−<0.01' : '<0.01';
  return label;
}

export function accountFilter(row: DebtAccountBalance) {
  if (row.side === 'conflict' || row.difference === null) return 'unclassified';
  return row.matched ? 'matched' : 'differences';
}

export function isDormant(row: DebtAccountBalance) {
  return (
    accountFilter(row) === 'matched' &&
    row.unsupported.length === 0 &&
    [
      row.opening,
      row.debit,
      row.credit,
      row.closing,
      row.ticket,
      row.otherSupported,
      row.difference,
      row.ticketDifference,
    ].every((value) => value !== null && amount(value).isZero())
  );
}

// Display only. Preserve the server's signed comparisons and evidence flags even
// when two accounts (or two sources in the same account) offset each other.
export function controlSummary({
  debtAccounts,
  debtCoverage,
}: Pick<TicketDashboard, 'debtAccounts' | 'debtCoverage'>) {
  const sides = Object.values(debtCoverage);
  const configured = sides.every((s) => s.configured);
  let gap = amount('0');
  let differences = 0;
  let unclassified = 0;
  for (const row of debtAccounts ?? []) {
    if (accountFilter(row) === 'unclassified') unclassified++;
    else if (!row.matched) differences++;
    if (row.difference !== null) gap = gap.plus(amount(row.difference).abs());
  }
  const conflict = unclassified > 0 || sides.some((s) => s.numerical === 'classification_conflict');
  const unavailable =
    debtAccounts === null ||
    conflict ||
    sides.some((s) => s.numerical === 'unavailable' || s.book === null || s.difference === null);
  const review =
    differences > 0 || !gap.isZero() || sides.some((s) => s.numerical === 'difference');
  return {
    gap: unavailable ? null : gap.toFixed(),
    differences,
    unclassified,
    conflict,
    configured,
    review,
    matched: !unavailable && configured && !review,
  };
}

const bands = [
  ['notDue', 'Not due'],
  ['dueToday', 'Due today'],
  ['days1To30', '1–30 days overdue'],
  ['days31To60', '31–60 days overdue'],
  ['over60', 'Over 60 days overdue'],
  ['unknown', 'Unknown due date'],
] as const;

export function ageingBands(age: DebtCoverage['ageing']) {
  const values = bands.map(([key, label]) => ({
    label,
    value: age[key],
    size: amount(age[key]).abs(),
  }));
  const peak = values.reduce((max, { size }) => (size.gt(max) ? size : max), amount('0'));
  return values.map(({ label, value, size }) => ({
    label,
    value,
    width: peak.isZero() ? '0%' : size.div(peak).times('100').toFixed(2) + '%',
  }));
}
