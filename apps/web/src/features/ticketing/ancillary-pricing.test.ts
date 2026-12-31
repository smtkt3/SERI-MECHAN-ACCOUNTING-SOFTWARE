import { describe, expect, it } from 'vitest';
import { receiptAncillarySchema, ticketSaleDraftSchema } from '@erp/contracts';
import { serviceTotals, ticketPrices } from './ancillary-pricing';

const line = ticketSaleDraftSchema.shape.lines.element.parse({
  ticketNumber: '2320000000001',
  category: 'adult',
  passenger: 'Example',
  carrier: 'MH',
  issuer: '232',
  sell: '1000',
  cost: '800',
  supplierTax: '32',
  ancillaries: [
    { service: 'Baggage', details: '20 kg', sell: '150', cost: '100', agencyFee: '10' },
    { service: 'Seat', sell: '55', cost: '45', agencyFee: '0' },
  ],
});

describe('Passenger ancillary breakdown', () => {
  it('keeps fare prices separate while editing and includes the services exactly once when saved', () => {
    const receipt = ticketPrices(line, 'include');
    expect(receipt).toMatchObject({ sell: '1215.0000', cost: '945.0000', supplierTax: '32.0000' });
    expect(ticketPrices(receipt, 'exclude')).toEqual(line);
    expect(ticketPrices(ticketPrices(receipt, 'exclude'), 'include')).toEqual(receipt);
    expect(ticketPrices({ ...line, sell: '' }, 'include').sell).toBe('');
  });

  it('preserves fractional prices across bulk applications and never bills a fee twice', () => {
    const item = receiptAncillarySchema.parse({
      service: 'Lounge',
      sell: '0.1234',
      cost: '0.1111',
      agencyFee: '0.0001',
    });
    expect(serviceTotals([item], 1000)).toEqual({
      sell: '123.4000',
      cost: '111.1000',
      fee: '0.1000',
      charge: '123.5000',
    });
  });

  it('rejects invalid amounts, blank other services and unrecognized fields', () => {
    const example = { service: 'Meal', sell: '20', cost: '10', agencyFee: '0' };
    for (const patch of [
      { sell: '0', cost: '0' },
      { service: 'Other' },
      { cost: '-1' },
      { sell: '2e6' },
      { agencyFee: '0.00001' },
      { cost: 2 },
      { profit: '99' },
    ]) {
      expect(receiptAncillarySchema.safeParse({ ...example, ...patch }).success).toBe(false);
    }
  });
});
