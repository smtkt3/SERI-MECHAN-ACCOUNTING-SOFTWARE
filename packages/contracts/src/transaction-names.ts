/** Presentation only. Never use display names to choose a posting rule, URL or permission. */
export type TransactionTone = 'sale' | 'receive' | 'pay' | 'refund' | 'adjust' | 'neutral';
export type TransactionInfo = Readonly<{ label: string; tone: TransactionTone }>;
const names = new Map<string, TransactionInfo>();
function register(label: string, tone: TransactionTone, ...aliases: string[]) {
  const info = Object.freeze({ label, tone });
  for (const alias of [label, ...aliases]) names.set(key(alias), info);
}
function key(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[ _-]+/g, '_');
}

register('Ticket Sale', 'sale', 'sale', 'ticket', 'receivable', 'payable');
register(
  'Receive Voucher',
  'receive',
  'receipt_voucher',
  'receive',
  'receipt',
  'collection',
  'payment_received',
  'customer_payment',
  'agent_payment',
);
register('Payment Voucher', 'pay', 'supplier_payment', 'payment', 'pay', 'supplier_settlement');
register('Advance Received', 'receive', 'customer_advance', 'agent_advance', 'advance');
register('Advance Payment', 'pay', 'supplier_advance', 'advance_paid');
register('Ticket Refund', 'refund', 'refund', 'refund_offset');
register('Refund Payment', 'refund', 'refund_payout', 'customer_refund_payment');
register('Supplier Refund', 'receive', 'supplier_return', 'refund_from_supplier');
register('Ancillary Sale', 'sale', 'ancillary');
register('Ticket Reissue', 'sale', 'reissue');
register(
  'Receipt Adjustment',
  'adjust',
  'correction',
  'receipt_correction',
  'ticket_adjustment',
  'ticket_change',
);
register(
  'Payment Adjustment',
  'adjust',
  'supplier_correction',
  'payment_correction',
  'supplier_payment_correction',
  'supplier_payment_accounting_correction',
);
register('Expense Voucher', 'pay', 'expense', 'expense_accrual');
register('Contra Voucher', 'adjust', 'contra', 'cash_transfer');
register('Journal Voucher', 'neutral', 'manual_journal', 'manual', 'journal_workflow', 'journal');
register('Reversal Entry', 'refund', 'reverse', 'reversal');
register(
  'Credit Applied',
  'adjust',
  'apply_credit',
  'credit_application',
  'supplier_credit_applied',
);
register('Credit Returned', 'refund', 'credit_return');
register('Customer Credit', 'adjust', 'party_credit');
register('Control Account Transfer', 'adjust', 'party_transfer');
register('Payment Reassigned', 'adjust', 'supplier_reallocation');
register('Credit Adjustment', 'adjust');
register('Supplier Recovery', 'receive', 'recovery');
register('Payable Offset', 'adjust');
register('Card Payment or Refund', 'adjust', 'card_credit');
register('Card Purchase or Charge', 'pay', 'card_charge');
register('Supplier Bill', 'pay', 'supplier_bill');
register('Payroll Advance', 'pay', 'payroll_advance');
register('Payroll Payment', 'pay', 'payroll_settlement');
register('Payroll Accrual', 'neutral', 'payroll_run');

export interface TransactionSource {
  readonly transactionKind?: string | null | undefined;
  readonly sourceDocumentType?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly reversesId?: string | null | undefined;
}
export type TransactionInput = TransactionSource | string | undefined | null;
function resolveType(input: TransactionInput): string {
  if (typeof input === 'string') return input;
  if (input?.reversesId) return 'reversal';
  return input?.transactionKind ?? input?.sourceDocumentType ?? 'journal';
}
/** Audit actions (Create, Post, Approve, etc.) are verbs, not document types. */
export function transactionActivity(action: string): string {
  return names.get(key(action))?.label ?? action.replaceAll('_', ' ');
}
export function transactionInfo(input: TransactionInput): TransactionInfo {
  const type = resolveType(input);
  return names.get(key(type)) ?? { label: type.replaceAll('_', ' ') || 'Other', tone: 'neutral' };
}
export function transactionLabel(input: TransactionInput): string {
  return transactionInfo(input).label;
}

/** Replace only exact generated captions on matching sources. Retain user descriptions verbatim. */
export function transactionDescription(row: TransactionSource): string {
  const text = row.description;
  if (!text) return '—';
  if (
    !row.reversesId &&
    ((row.sourceDocumentType === 'receipt_voucher' && text === 'Receipt voucher') ||
      (row.sourceDocumentType === 'ticket_sale' && text === 'Ticket sale') ||
      (row.sourceDocumentType === 'supplier_payment' && text === 'Supplier payment') ||
      (row.sourceDocumentType === 'supplier_correction' &&
        text === 'Supplier payment accounting correction'))
  )
    return transactionLabel(row);
  return text;
}
