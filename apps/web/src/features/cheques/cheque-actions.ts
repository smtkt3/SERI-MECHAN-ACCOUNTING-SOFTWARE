import { allowsSection, type ChequeKind, type ChequeRecord } from '@erp/contracts';
import type { Capabilities } from '@/entities/workspace';
import { parseFinancialDecimal as decimal } from '@erp/financial-math';
import { groupedDigits, exact } from '@/shared/format';

export type ChequeAction = NonNullable<ChequeRecord['events']>[number]['action'];
export const labels = {
  awaiting_deposit: 'Awaiting deposit',
  deposited: 'Deposited',
  issued: 'Issued',
  cleared: 'Cleared',
  bounced: 'Bounced',
  cancelled: 'Cancelled',
};
export const eventLabels = { clear: 'Clear', bounce: 'Mark bounced', cancel: 'Cancel cheque' };
export function chequeStatus(entry: ChequeRecord) {
  return (
    entry.status ??
    (entry.kind === 'payment'
      ? 'issued'
      : entry.kind === 'deposit' || entry.deposited
        ? 'deposited'
        : 'awaiting_deposit')
  );
}
export function canRecordCheque(
  caps: Pick<Capabilities, 'roles' | 'permissions' | 'sectionAccess'>,
  kind: ChequeKind,
) {
  return (
    caps.permissions.includes('accounting.ledger.read') &&
    caps.permissions.includes('accounting.journal.create') &&
    !caps.roles.includes('external_auditor') &&
    allowsSection(caps.sectionAccess, '/cheque-' + kind, 'create')
  );
}
export function availableActions(record: ChequeRecord): ChequeAction[] {
  if (record.kind === 'receive')
    return !record.deposited && chequeStatus(record) === 'awaiting_deposit' ? ['cancel'] : [];
  switch (chequeStatus(record)) {
    case 'issued':
      return record.kind === 'payment' ? ['clear', 'bounce', 'cancel'] : [];
    case 'deposited':
      return record.kind === 'deposit' ? ['clear', 'bounce'] : [];
    case 'cleared':
      return ['bounce'];
    default:
      return [];
  }
}
export function journalLabel(record: ChequeRecord, action: ChequeAction) {
  if (action === 'clear') return 'Posted journal number';
  if (action === 'bounce' && chequeStatus(record) === 'cleared')
    return 'Posted reversal journal number';
  return '';
}
export function chequeMoney(v: string) {
  return /[1-9]/.test(v.split('.')[1]?.slice(2) ?? '') ? groupedDigits(v) : exact(v);
}
export function eventMinimum(record: ChequeRecord, action: ChequeAction) {
  return action === 'cancel' || record.entryDate > record.chequeDate
    ? record.entryDate
    : record.chequeDate;
}

export function canPrintCheque(
  caps: Pick<Capabilities, 'permissions' | 'sectionAccess'>,
  kind: ChequeKind,
) {
  const path = '/cheque-' + kind;
  return (
    caps.permissions.includes('accounting.ledger.read') &&
    allowsSection(caps.sectionAccess, path, 'view') &&
    allowsSection(caps.sectionAccess, path, 'print')
  );
}

export function chequePageTotals(items: readonly Pick<ChequeRecord, 'amount' | 'currency'>[]) {
  const values = new Map<string, ReturnType<typeof decimal>>();
  for (const item of items) {
    const balance = values.get(item.currency) ?? decimal('0');
    values.set(item.currency, balance.plus(decimal(item.amount)));
  }
  return Array.from(values, ([currency, amount]) => ({
    currency,
    amount: chequeMoney(amount.toFixed(4)),
  }));
}
