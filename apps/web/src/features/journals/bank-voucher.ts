import { z } from 'zod';
import {
  allowsSection,
  BankReviewQuerySchema,
  IsoDateStringSchema,
  type BankReviewRevision,
  type JournalDraft,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import type { Capabilities } from '@/entities/workspace';

type Kind = 'payment' | 'receive';
const linkSchema = BankReviewQuerySchema.extend({
  bankAccount: z.uuid().transform((v) => v.toLowerCase()),
  rowHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.string().regex(/^[1-9]\d{0,9}$/),
});

export function bankLink(params: Pick<URLSearchParams, 'getAll'>, kind: Kind) {
  const keys = Object.keys(linkSchema.shape);
  if (!keys.some((key) => params.getAll(key).length)) return undefined;
  const [key, value, opposite] =
    kind === 'payment'
      ? (['pay', 'expense', 'receive'] as const)
      : (['receive', 'income', 'pay'] as const);
  const mode = params.getAll(key);
  if (mode.length !== 1 || mode[0] !== value || params.getAll(opposite).length) return null;
  const input = Object.fromEntries(
    keys.map((key) => [key, params.getAll(key).length === 1 ? params.getAll(key)[0] : undefined]),
  );
  return linkSchema.safeParse(input).data ?? null;
}
export type BankLink = z.infer<typeof linkSchema>;
export function canPrepareBankVoucher(
  caps: Pick<Capabilities, 'permissions' | 'roles' | 'sectionAccess'>,
  kind: Kind,
) {
  return (
    !caps.roles.includes('external_auditor') &&
    ['accounting.ledger.read', 'accounting.account.read', 'accounting.journal.create'].every((p) =>
      caps.permissions.includes(p),
    ) &&
    allowsSection(caps.sectionAccess, '/bank-review') &&
    allowsSection(caps.sectionAccess, '/' + kind + '-vouchers', 'create')
  );
}
export function bankPrefill(
  link: BankLink,
  review: BankReviewRevision | null | undefined,
  kind: Kind,
  base: string,
) {
  if (
    !review?.control ||
    String(review.revision) !== link.revision ||
    review.currency !== base ||
    review.matches.some((m) => m.rowHash === link.rowHash)
  )
    return;
  const rows = review.control.rows.filter((row) => row.rowHash === link.rowHash);
  const row = rows[0];
  if (
    rows.length !== 1 ||
    !row ||
    !IsoDateStringSchema.safeParse(row.date).success ||
    row.date < review.from ||
    row.date > review.to
  )
    return;
  try {
    const signed = parseFinancialDecimal(row.amount);
    if (
      signed.isZero() ||
      signed.isNegative() !== (kind === 'payment') ||
      (['MYR', 'BDT'].includes(base) && signed.decimalPlaces() > 2)
    )
      return;
    const description = kind === 'payment' ? 'Bank charge' : 'Bank interest';
    return {
      funding: link.bankAccount,
      date: row.date,
      amount: signed.abs().toFixed(),
      description,
      token: '[BANK:' + link.bankAccount + ':' + link.rowHash + ']',
      currency: base,
      kind,
      ledgerVersion: review.ledgerVersion,
    };
  } catch {
    return;
  }
}
export type BankPrefill = NonNullable<ReturnType<typeof bankPrefill>>;
export function validBankDraft(source: BankPrefill, draft: JournalDraft) {
  const paying = source.kind === 'payment';
  const [category, bank] = draft.lines;
  return (
    draft.voucherKind === source.kind &&
    draft.accountingDate === source.date &&
    draft.businessDate === source.date &&
    draft.description?.endsWith(' · ' + source.token) === true &&
    draft.lines.length === 2 &&
    !!category &&
    category.accountId !== source.funding &&
    category.classification === (paying ? 'expense' : 'income') &&
    category.direction === (paying ? 'debit' : 'credit') &&
    !!bank &&
    bank.classification === 'asset' &&
    bank.accountId === source.funding &&
    bank.direction === (paying ? 'credit' : 'debit') &&
    draft.lines.every(
      (line) =>
        line.currency === source.currency && parseFinancialDecimal(source.amount).eq(line.amount),
    )
  );
}
