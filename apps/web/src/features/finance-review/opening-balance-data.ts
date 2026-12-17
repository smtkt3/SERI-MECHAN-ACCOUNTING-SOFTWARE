import { z } from 'zod';
import { IsoDateStringSchema } from '@erp/contracts';
import { parseFinancialDecimal, type FinancialDecimalValue } from '@erp/financial-math';

const detailKinds = ['receivable', 'payable', 'advance', 'airline_deposit', 'bank'] as const;
const reference = z.string().min(1).max(120);
const money = z.string().refine((value) => {
  try {
    parseFinancialDecimal(value, 'NON_NEGATIVE_MONEY');
    return true;
  } catch {
    return false;
  }
}, 'Use an unsigned decimal amount with up to four fractional digits.');

const balanceRow = z.strictObject({
  reference,
  cutover_date: IsoDateStringSchema,
  currency: z.string().regex(/^[A-Z]{3}$/),
  account_code: reference,
  debit: money,
  credit: money,
});

export const trialBalanceRow = balanceRow.extend({
  kind: z.enum(['ledger', ...detailKinds]),
});

export const openingItemRow = balanceRow.extend({
  kind: z.enum(detailKinds),
  party_reference: reference,
});

export const trialBalanceColumns = Object.keys(trialBalanceRow.shape);
export const openingItemColumns = Object.keys(openingItemRow.shape);

export type CutoverBalance = z.infer<typeof trialBalanceRow>;
export type CutoverItem = z.infer<typeof openingItemRow>;

export function checkOpeningBalances(
  balances: readonly CutoverBalance[],
  items: readonly CutoverItem[],
  date: string,
  currency: string,
) {
  const accounts = new Map<string, CutoverBalance>();
  const totals = new Map<string, { count: number; net: FinancialDecimalValue }>();
  const issues: string[] = [];
  let debit = parseFinancialDecimal('0');
  let credit = parseFinancialDecimal('0');

  for (const row of balances) {
    if (accounts.has(row.account_code)) {
      issues.push(`Trial balance repeats account ${row.account_code}.`);
      continue;
    }
    accounts.set(row.account_code, row);
    if (row.cutover_date !== date || row.currency !== currency) {
      issues.push(
        `Trial balance account ${row.account_code} has a different cutover date or currency.`,
      );
      continue;
    }
    const dr = parseFinancialDecimal(row.debit);
    const cr = parseFinancialDecimal(row.credit);
    if (!dr.isZero() && !cr.isZero()) {
      issues.push(`Trial balance account ${row.account_code} has both a debit and a credit.`);
    }
    debit = debit.plus(dr);
    credit = credit.plus(cr);
  }

  const references = new Set<string>();
  for (const row of items) {
    if (references.has(row.reference)) {
      issues.push(`Supporting reference ${row.reference} is duplicated.`);
      continue;
    }
    references.add(row.reference);
    const account = accounts.get(row.account_code);
    if (account?.kind !== row.kind || row.currency !== currency || row.cutover_date !== date) {
      issues.push(
        `Supporting reference ${row.reference} has a different account, category, currency, or cutover date.`,
      );
      continue;
    }
    const dr = parseFinancialDecimal(row.debit);
    const cr = parseFinancialDecimal(row.credit);
    if (dr.isZero() === cr.isZero()) {
      issues.push(`Supporting reference ${row.reference} requires one nonzero debit or credit.`);
      continue;
    }
    const existing = totals.get(row.account_code);
    totals.set(row.account_code, {
      count: (existing?.count ?? 0) + 1,
      net: (existing?.net ?? parseFinancialDecimal('0')).plus(dr).minus(cr),
    });
  }

  if (!balances.length) issues.push('Load a trial balance with at least one account.');
  if (!debit.eq(credit)) issues.push('Trial balance debits and credits are different.');
  const accountsChecked = [...accounts.values()].map((row) => {
    const amount = parseFinancialDecimal(row.debit).minus(row.credit);
    const detail = totals.get(row.account_code);
    const hasSchedule = row.kind !== 'ledger';
    const difference = hasSchedule ? amount.minus(detail?.net ?? '0') : null;
    const matched = difference === null || (difference.isZero() && (amount.isZero() || !!detail));
    return {
      account: row.account_code,
      kind: row.kind,
      balance: amount.toFixed(4),
      detailCount: detail?.count ?? 0,
      detail: hasSchedule ? (detail?.net.toFixed(4) ?? '0.0000') : null,
      difference: difference?.toFixed(4) ?? null,
      matched,
    };
  });
  return {
    debit: debit.toFixed(4),
    credit: credit.toFixed(4),
    difference: debit.minus(credit).toFixed(4),
    issues,
    accounts: accountsChecked,
    reconciled: issues.length === 0 && accountsChecked.every((account) => account.matched),
  };
}
