import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { correctionChangeSchema, type CardItem, type TicketDetail } from '@erp/contracts';
import { receiptPayments } from './credit-impact';
import { CaptureStatus, ReadOnlyCapture, correctionTender, linkedCapture } from './posted-card';

const tender = {
  voucherId: '019c30ec-1a25-7000-8000-000000000102',
  method: 'bank',
  accountId: '019c30ec-1a25-7000-8000-000000000202',
  account: 'Test bank',
  amount: '1000.0000',
  valueDate: '2026-12-28',
  reference: 'TEST-TERMINAL-01',
  card: { expectedDate: '2027-01-01', feeRate: '1.5', fee: '15.00' },
};

const pending: CardItem = {
  id: 'capture',
  saleId: 'sale',
  voucherId: tender.voucherId,
  receipt: 'TR-TEST',
  bankId: tender.accountId,
  bank: tender.account,
  branchId: null,
  reference: tender.reference,
  capturedOn: tender.valueDate,
  entryDate: tender.valueDate,
  expectedDate: tender.card.expectedDate,
  amount: tender.amount,
  fee: tender.card.fee,
  net: '985.00',
  payoutId: null,
  paidOn: null,
  depositReference: null,
  journalId: null,
  status: 'pending',
  history: [],
};

describe('Posted card collections', () => {
  it.each(['MYR', 'BDT'])('preserves the captured %s leg when correcting a split', (currency) => {
    const card = correctionTender(tender, currency);
    const cash = correctionTender(
      {
        voucherId: tender.voucherId,
        accountId: '019c30ec-1a25-7000-8000-000000000203',
        method: 'cash',
        account: 'Test cash',
        amount: '250',
        valueDate: tender.valueDate,
      },
      currency,
    );
    const correction = correctionChangeSchema.parse({
      kind: 'payment',
      voucherId: tender.voucherId,
      payments: [card, { ...cash, amount: '200' }],
    });
    expect(correction).toMatchObject({ payments: [{ card: tender.card }, { amount: '200.0000' }] });
    expect(cash).not.toHaveProperty('card');
    const markup = renderToStaticMarkup(<ReadOnlyCapture row={card} bank={tender.account} />);
    expect(markup).toContain(currency + ' 1,000.00');
    expect(markup).toContain(currency + ' 985.00');
    expect(markup).toContain(tender.reference);
    expect(markup).not.toMatch(/<(input|select|button)/);
  });

  it('keeps the gross collection independent of fees and ordinary bank legs', () => {
    const detail = {
      document: { id: 'sale' },
      paymentHistory: [{ id: tender.voucherId, amount: '1200' }],
      receiptEdit: { payments: [tender, { ...tender, card: undefined, amount: '200' }] },
    } as TicketDetail;
    const result = receiptPayments(detail, undefined);
    expect(result.received).toBe('1200.0000');
    expect(result.groups[0]?.lines[0]?.card?.fee).toBe('15.00');
    expect(result.groups[0]?.lines[1]?.card).toBeUndefined();
  });

  it('only links the exact sale, voucher, bank and reference', () => {
    const register = { today: '2026-12-29', items: [pending] };
    const lookup = (patch: Partial<typeof tender> = {}) =>
      linkedCapture(register, pending.saleId, tender.voucherId, { ...tender, ...patch });
    expect(lookup()).toBe(pending);
    expect(lookup({ accountId: 'other' })).toBeUndefined();
    expect(lookup({ reference: 'unrelated' })).toBeUndefined();
    expect(linkedCapture(register, 'other', tender.voucherId, tender)).toBeUndefined();
    expect(linkedCapture(register, 'sale', 'other', tender)).toBeUndefined();
  });

  it('keeps the expected payout separate from posted fee and net proceeds', () => {
    const waiting = renderToStaticMarkup(<CaptureStatus item={pending} currency="MYR" />);
    expect(waiting).toContain('Pending deposit');
    expect(waiting).toContain('Expected 01 Jan 2027');
    expect(waiting).not.toContain('Deposited');
    const paid = renderToStaticMarkup(
      <CaptureStatus
        item={{ ...pending, status: 'settled', paidOn: '2027-01-04', fee: '16.00', net: '984.00' }}
        currency="BDT"
      />,
    );
    expect(paid).toContain('Settled');
    expect(paid).toContain('Deposited 04 Jan 2027');
    expect(paid).toContain('BDT 16.00');
    expect(paid).toContain('BDT 984.00');
    expect(paid).not.toContain('Expected');
  });
});
