import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import {
  allowsSection,
  type ControlArea,
  type ControlResult,
  type ControlRow,
  controlPermissions,
} from '@erp/contracts';
import type { Capabilities } from '@/entities/workspace';
import { exact, groupedDigits } from '@/shared/format';

export type Row = ControlResult['rows'][number];
export function allowed(caps: Capabilities, area: ControlArea) {
  const access = caps.sectionAccess;
  const branch = caps.branchView?.id;
  if (caps.branchView?.companyWide === false && !branch) return false;
  if (!controlPermissions(area).every((p) => caps.permissions.includes(p))) return false;
  if (area === 'daily-cash') {
    return (
      !access ||
      ((access.scope === 'company' || access.scope === 'branch') &&
        ((!access.branchIds && access.scope !== 'branch') ||
          (!!branch && !!access.branchIds?.includes(branch))) &&
        access.privateFields.includes('bankBalance') &&
        allowsSection(access, '/calendar') &&
        allowsSection(access, '/cash-book'))
    );
  }
  return (
    caps.branchView?.companyWide !== false &&
    (!access ||
      (access.scope === 'company' &&
        !access.branchIds &&
        allowsSection(access, '/calendar') &&
        area === 'fixed-assets' &&
        allowsSection(access, '/master-entry/asset')))
  );
}
export function alert(row: Row, today: string) {
  if ('margin' in row)
    return decimal(row.margin).lt(0)
      ? 'Loss'
      : decimal(row.impact).lt(0)
        ? 'Margin down'
        : decimal(row.margin).eq(0)
          ? 'Break-even'
          : 'Positive';
  if ('book' in row && row.state !== 'Disposed' && row.due && row.due <= today)
    return 'Service due';
  if (
    'expected' in row &&
    row.state === 'In review' &&
    row.variance &&
    !ledgerAmount(row.variance).isZero()
  )
    return 'Variance';
  return row.state;
}
export function needsReview(row: Row, today: string) {
  return [
    'Loss',
    'Margin down',
    'Break-even',
    'Overdue',
    'Escalated',
    'Broken promise',
    'Over limit',
    'Follow up',
    'Service due',
    'Variance',
    'Changed',
    'In review',
    'Returned',
  ].includes(alert(row, today));
}
export function aging(row: ControlRow<'collections'>) {
  return !row.days
    ? 'Current'
    : row.days <= 30
      ? '1–30'
      : row.days <= 60
        ? '31–60'
        : row.days <= 90
          ? '61–90'
          : '91+';
}
// Preserve sub-cent differences and ledger totals above a single MONEY column.
function ledgerAmount(value: string) {
  return decimal(value, {
    name: 'Cash balance',
    precision: 80,
    scale: 4,
    maxIntegerDigits: 76,
    allowNegative: true,
    allowZero: true,
  });
}
export function cashAmount(value: string) {
  const amount = ledgerAmount(value);
  return groupedDigits(amount.toFixed(amount.decimalPlaces() > 2 ? 4 : 2));
}
export function cashTotal(values: string[]) {
  return cashAmount(values.reduce((sum, value) => sum.plus(value), decimal('0')).toFixed());
}
export function countDifference(expected: string, value: string) {
  if (!/^(0|[1-9]\d{0,15})(\.\d{1,2}0{0,2})?$/.test(value)) return null;
  return decimal(value).minus(ledgerAmount(expected));
}
function total(values: string[]) {
  return exact(values.reduce((s, v) => s.plus(v), decimal('0')).toFixed());
}
export function stats(data: ControlResult): [string, string][] {
  switch (data.area) {
    case 'daily-cash':
      return [
        ['Opening', cashTotal(data.rows.map((r) => r.opening))],
        ['Received', cashTotal(data.rows.map((r) => r.received))],
        ['Paid out', cashTotal(data.rows.map((r) => r.paid))],
        ['Expected', cashTotal(data.rows.map((r) => r.expected))],
      ];
    case 'collections':
      return [
        ['Outstanding', total(data.rows.map((r) => r.balance))],
        ['Overdue', total(data.rows.filter((r) => r.days > 0).map((r) => r.balance))],
        ['Unassigned', String(data.rows.filter((r) => !r.staff).length)],
        ['Escalated', String(data.rows.filter((r) => r.state === 'Escalated').length)],
      ];
    case 'fixed-assets':
      return [
        ['Registered', String(data.rows.length)],
        ['In use', String(data.rows.filter((r) => r.state === 'In use').length)],
        ['Service due', String(data.rows.filter((r) => needsReview(r, data.today)).length)],
        ['Book value', total(data.rows.map((r) => r.book))],
      ];
    case 'profit-leakage':
      return [
        ['Original margin', total(data.rows.map((r) => r.original))],
        ['Posted margin', total(data.rows.map((r) => r.margin))],
        [
          'Margin lost',
          total(
            data.rows
              .filter((r) => decimal(r.impact).lt(0))
              .map((r) => decimal(r.impact).negated().toFixed()),
          ),
        ],
        ['Loss-making', String(data.rows.filter((r) => decimal(r.margin).lt(0)).length)],
      ];
  }
}
