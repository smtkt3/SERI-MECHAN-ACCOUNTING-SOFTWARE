import { describe, expect, it } from 'vitest';
import { fieldKey } from '@/shared/form-validation';
import { receiptSchemaIssue } from './receipt-field-issues';

describe('field errors in the receipt editor', () => {
  it.each([
    ['body.draft.lines[20].ticketNumber', 'lines.20.ticketNumber'],
    ['draft.extraBookings[1].pnr', 'extraBookings.1.pnr'],
    ['collectionPlan.payments[0].accountId', 'payments.0.accountId'],
    ['voucher.abc.payments[1].amount', 'voucher.abc.payments.1.amount'],
  ])('keeps row identity for %s', (path, expected) => {
    expect(fieldKey(path)).toBe(expected);
  });

  it('distinguishes the default booking from additional sources', () => {
    const issue = (path: (string | number)[]) =>
      fieldKey(receiptSchemaIssue(path, 'Invalid input').field ?? '');
    expect(issue(['purchaseSource'])).toBe('sourceId');
    expect(issue(['extraBookings', 1, 'purchaseSource'])).toBe('extraBookings.1.sourceId');
    expect(issue(['extraBookings', 0, 'pnr'])).toBe('extraBookings.0.pnr');
    expect(issue(['lines', 20, 'issuer'])).toBe('lines.20.ticketNumber');
    expect(issue(['lines', 20, 'carrier'])).toBe('carrier');
    expect(issue(['lines', 20, 'supplierTax'])).toBe('lines.20.cost');
    expect(issue(['allocations', 3, 'itemId'])).toBe('allocations.3.itemId');
  });

  it('gives the bank reference its own message and row', () => {
    expect(receiptSchemaIssue(['payments', 2, 'reference'], 'Invalid input')).toEqual({
      field: ['payments', 2, 'reference'],
      message: 'Enter a payment reference.',
    });
  });
});
