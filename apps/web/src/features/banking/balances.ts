import type { LedgerManagementReport, CardRegister } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';

export function balances(report: LedgerManagementReport) {
  let cash = dec('0'),
    bank = dec('0');
  for (const a of report.groups) {
    if (
      !a.cashKind ||
      !dec(a.opening).plus(a.debit).minus(a.credit).plus(a.adjustment).eq(a.closing)
    )
      return;
    if (a.cashKind === 'bank') bank = bank.plus(a.closing);
    else cash = cash.plus(a.closing);
  }
  for (const [field, total] of [
    ['debit', 'received'],
    ['credit', 'paid'],
    ['adjustment', 'adjustment'],
  ] as const) {
    if (!report.groups.reduce((sum, a) => sum.plus(a[field]), dec('0')).eq(report.totals[total]))
      return;
  }
  if (report.cashClosing === undefined || !cash.plus(bank).eq(report.cashClosing)) return;
  return { cash: cash.toFixed(4), bank: bank.toFixed(4) };
}
export function pendingCards(register: CardRegister) {
  const pending = register.items.filter((i) => !i.payoutId);
  return {
    gross: pending.reduce((v, i) => v.plus(i.amount), dec('0')).toFixed(4),
    overdue: pending.filter((i) => i.expectedDate < register.today).length,
    disputes: register.items.filter((i) => i.status === 'dispute').length,
    fees: register.items
      .filter((i) => i.payoutId && i.paidOn === register.today)
      .reduce((v, i) => v.plus(i.fee), dec('0'))
      .toFixed(4),
  };
}
