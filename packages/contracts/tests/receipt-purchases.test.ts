import { expect, it } from 'vitest';
import {
  correctionChangeSchema,
  receiptAncillarySchema,
  receiptServiceSchema,
} from '../src/ticketing';
const source = '019b4a00-0000-7000-8000-000000000001';
const service = { service: 'Seat', cost: '20', sell: '25', agencyFee: '0', reference: 'E1' };
it('keeps the ticket default and preserves a specific purchase at issue and after posting', () => {
  expect(receiptAncillarySchema.parse(service)).not.toHaveProperty('purchaseSourceId');
  const separate = { ...service, purchaseSourceId: source, merchant: 'Example Airways' };
  expect(receiptAncillarySchema.parse(separate)).toMatchObject({
    purchaseSourceId: source,
    cost: '20.0000',
  });
  expect(
    receiptServiceSchema.shape.change.parse({
      ...separate,
      kind: 'ancillary',
      originalTicket: '9870000000123',
      changeDate: '2026-12-24',
    }),
  ).toMatchObject({ purchaseSourceId: source, merchant: 'Example Airways' });
  expect(
    receiptAncillarySchema.safeParse({ ...separate, purchaseSourceId: 'free text' }).success,
  ).toBe(false);
});
it('requires buyer evidence and a nonnegative exact credit and rejects client-supplied ledger accounts', () => {
  const buyer = {
    kind: 'buyer',
    customerId: source,
    retained: '125.50',
    evidence: 'Payment reference 51',
  };
  expect(correctionChangeSchema.parse(buyer)).toMatchObject({ retained: '125.5000' });
  for (const invalid of [
    { retained: '-1' },
    { retained: 1 },
    { retained: '2e2' },
    { evidence: '  ' },
    { accountId: source },
  ])
    expect(correctionChangeSchema.safeParse({ ...buyer, ...invalid }).success).toBe(false);
});
