import type { TicketReceiptDraft } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
export type Tender = TicketReceiptDraft['payments'][number];
export const validAmount = (v: string) => /^(0|[1-9]\d{0,15})(?:\.\d{1,2}0{0,2})?$/.test(v);
export const validRate = (v: string) => /^(0|[1-9]\d?)(?:\.\d{1,4})?$/.test(v);
export function estimatedFee(amount: string, rate: string) {
  return validAmount(amount) && validRate(rate)
    ? dec(amount).times(rate).dividedBy('100').toFixed(2, 4)
    : '';
}
export function netDeposit(amount: string, fee: string) {
  return validAmount(amount) && validAmount(fee) && dec(amount).greaterThan(fee)
    ? dec(amount).minus(fee).toFixed(2)
    : '';
}
export function dueDay(date: string, days: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function refreshCard(row: Tender, patch: Partial<Tender>): Tender {
  const next = { ...row, ...patch };
  if (next.method !== 'bank' || row.accountId !== next.accountId) {
    delete next.card;
    return next;
  }
  if (next.card?.feeRate !== undefined && patch.amount !== undefined)
    next.card = { ...next.card, fee: estimatedFee(next.amount, next.card.feeRate) };
  return next;
}
export function cardIssue(row: Tender) {
  const c = row.card;
  if (!c) return undefined;
  if (row.method !== 'bank')
    return { field: 'accountId', message: 'Choose the bank receiving the card deposit.' };
  if (!row.reference?.trim() || /(?:\d[ -]?){13,19}/.test(row.reference))
    return { field: 'reference', message: 'Use the terminal approval code, never a card number.' };
  if (!c.expectedDate || c.expectedDate < row.valueDate)
    return {
      field: 'card.expectedDate',
      message: 'Choose a settlement date on or after the card payment.',
    };
  if (!validAmount(row.amount) || !dec(row.amount).isPositive() || dec(row.amount).isZero())
    return { field: 'amount', message: 'Enter the captured amount to the nearest cent.' };
  if (
    c.feeRate !== undefined &&
    (!validRate(c.feeRate) ||
      !validAmount(c.fee) ||
      !validAmount(row.amount) ||
      !dec(estimatedFee(row.amount, c.feeRate)).eq(c.fee))
  )
    return { field: 'card.feeRate', message: 'Check the charge percentage and amount.' };
  if (!netDeposit(row.amount, c.fee))
    return {
      field: 'card.fee',
      message: 'Enter a fee from zero up to, but less than, the card amount.',
    };
  return undefined;
}
