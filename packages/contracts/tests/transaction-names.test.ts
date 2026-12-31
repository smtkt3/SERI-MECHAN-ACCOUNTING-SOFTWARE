import { describe, expect, it } from 'vitest';
import {
  transactionActivity,
  transactionDescription,
  transactionInfo,
  transactionLabel,
} from '../src/transaction-names';

describe('Shared transaction labels', () => {
  it.each([
    ['Ticket Sale', 'sale', 'ticket_sale', 'receivable', 'payable', 'Ticket'],
    ['Receive Voucher', 'receipt_voucher', 'Receive voucher', 'receipt', 'collection', 'receive'],
    ['Payment Voucher', 'supplier_payment', 'payment', 'Payment voucher'],
    ['Advance Received', 'advance', 'customer_advance'],
    ['Advance Payment', 'supplier_advance'],
    ['Ticket Refund', 'ticket_refund', 'refund'],
    ['Refund Payment', 'refund_payment', 'refund_payout'],
    ['Ancillary Sale', 'ancillary'],
    ['Ticket Reissue', 'reissue'],
    ['Receipt Adjustment', 'receipt_adjustment', 'correction'],
    ['Payment Adjustment', 'supplier_correction', 'Payment correction'],
    ['Expense Voucher', 'expense_accrual'],
    ['Contra Voucher', 'contra'],
    ['Journal Voucher', 'journal_workflow', 'manual_journal'],
    ['Reversal Entry', 'reverse'],
  ])('keeps %s consistent across feeds', (expected, ...kinds) => {
    for (const kind of kinds) {
      expect(transactionLabel(kind)).toBe(expected);
      expect(transactionLabel({ sourceDocumentType: kind })).toBe(expected);
      expect(transactionInfo(kind)).toEqual(transactionInfo(expected));
    }
  });
  it('preserves journal identity, custom descriptions and audit actions', () => {
    const original = Object.freeze({
      sourceDocumentType: 'receipt_voucher',
      description: 'Receipt voucher',
      sourceDocumentId: 'rv1',
    });
    expect(transactionDescription(original)).toBe('Receive Voucher');
    expect(original.description).toBe('Receipt voucher');
    expect(
      transactionDescription({ ...original, description: 'Receipt voucher for group A' }),
    ).toBe('Receipt voucher for group A');
    expect(transactionDescription({ ...original, sourceDocumentType: 'journal_workflow' })).toBe(
      'Receipt voucher',
    );
    expect(transactionActivity('post')).toBe('post');
    expect(transactionActivity('Received documents')).toBe('Received documents');
    expect(transactionLabel('unlisted_type')).toBe('unlisted type');
    expect(transactionLabel('constructor')).toBe('constructor');
  });
  it('uses scoped metadata before generic source types and gives reversals priority', () => {
    const line = {
      sourceDocumentType: 'journal_workflow',
      transactionKind: 'contra',
      description: 'Ticket sale',
    };
    expect(transactionLabel(line)).toBe('Contra Voucher');
    expect(transactionLabel({ ...line, reversesId: 'posted' })).toBe('Reversal Entry');
    expect(
      transactionLabel({ sourceDocumentType: 'receipt_adjustment', transactionKind: 'reissue' }),
    ).toBe('Ticket Reissue');
    expect(
      transactionLabel({ sourceDocumentType: 'party_credit', transactionKind: 'credit_return' }),
    ).toBe('Credit Returned');
    expect(transactionLabel('supplier_return')).toBe('Supplier Refund');
  });
});
