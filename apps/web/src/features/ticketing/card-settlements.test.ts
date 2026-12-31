import { describe, it, expect } from 'vitest';
import type { CardItem } from '@erp/contracts';
import {
  cardAccess,
  cardMovement,
  cardActions,
  matchesCard,
  settlementBatch,
} from './card-settlements';

const card: CardItem = {
  id: '1',
  bankId: 'B1',
  bank: 'Test Bank',
  branchId: 'KUL',
  saleId: 'R1',
  receipt: 'TR-1',
  reference: 'POS-11',
  voucherId: 'V1',
  capturedOn: '2026-12-28',
  expectedDate: '2026-12-30',
  amount: '100.0000',
  fee: '2.0000',
  net: '98.0000',
  entryDate: '2026-12-28',
  status: 'pending',
  history: [],
  payoutId: null,
  paidOn: null,
  depositReference: null,
  journalId: null,
};
const second = {
  ...card,
  id: '2',
  reference: 'POS-12',
  amount: '299.9900',
  fee: '4.89',
  net: '295.10',
  capturedOn: '2026-12-29',
};
const paid: CardItem = {
  ...card,
  status: 'settled',
  payoutId: 'P1',
  paidOn: '2026-12-31',
  depositReference: 'WIRE-5',
};
describe('Card settlement review', () => {
  it('matches a bank statement after per-line fee overrides and chooses the latest capture as the earliest settlement', () => {
    expect(settlementBatch([card, second], { '1': '0', '2': '4.99' }, '395.0000')).toMatchObject({
      available: true,
      matches: true,
      earliest: '2026-12-29',
      gross: '399.99',
      fee: '4.99',
      net: '395.00',
      lines: [
        { id: '1', fee: '0' },
        { id: '2', fee: '4.99' },
      ],
    });
    expect(settlementBatch([card, second], {}, '393.09')).toMatchObject({
      matches: false,
      difference: '-0.01',
    });
  });
  it('respects the release date without treating a future estimate as evidence', () => {
    const released: CardItem = {
      ...card,
      history: [
        {
          kind: 'release',
          date: '2026-12-29',
          reference: 'REL-2',
          reason: 'Terminal hold lifted',
          journalId: null,
        },
        {
          kind: 'reschedule',
          date: '2027-01-10',
          reference: null,
          reason: 'Later estimate',
          journalId: null,
        },
      ],
    };
    expect(settlementBatch([released], {}, '98').earliest).toBe('2026-12-29');
    expect(settlementBatch([{ ...released, status: 'dispute' }], {}, '98').matches).toBe(false);
  });
  it('blocks duplicate, stale, mixed bank, cross-branch and excessive selections', () => {
    for (const rows of [
      [card, card],
      [paid],
      [card, { ...second, branchId: null }],
      [card, { ...second, bankId: 'B2' }],
      Array.from({ length: 101 }, (_, i) => ({ ...card, id: String(i) })),
    ]) {
      expect(settlementBatch(rows, {}, '98').available).toBe(false);
    }
  });
  it('keeps exact values even above safe JS integers and rejects unsafe fee values', () => {
    expect(
      settlementBatch([{ ...card, amount: '9007199254740993.01' }], {}, '9007199254740991.01')
        .matches,
    ).toBe(true);
    for (const fee of ['', '-1', '1e2', '1.001', '100', '101'])
      expect(settlementBatch([card], { '1': fee }, '98').valid).toBe(false);
  });
  it('filters by sale, date type, status, bank and searchable references', () => {
    const f = {
      term: 'pos-11',
      sale: 'R1',
      date: '2026-12-30',
      field: 'expectedDate' as const,
      bank: 'B1',
      status: 'overdue',
    };
    expect(matchesCard(card, f, '2026-12-30')).toBe(false);
    expect(matchesCard(card, f, '2026-12-31')).toBe(true);
    expect(
      matchesCard(
        paid,
        { ...f, term: 'wire-5', date: '2026-12-31', field: 'paidOn', status: 'settled' },
        '2027-01-01',
      ),
    ).toBe(true);
    expect(matchesCard(card, { ...f, sale: 'other' }, '2026-12-31')).toBe(false);
  });
  it('preserves the posted deposit during a dispute and only counts posted movements', () => {
    const hold: CardItem = { ...paid, status: 'dispute' };
    const entry = {
      date: '2026-12-31',
      reference: 'B',
      reason: 'Bank dispute',
      journalId: 'journal',
    };
    const debit = { ...entry, kind: 'chargeback' };
    const credit = { ...entry, kind: 'recovery' };
    expect(cardMovement([hold, { ...card, status: 'dispute' }])).toMatchObject({
      deposited: '98.00',
      net: '98.00',
    });
    expect(
      cardMovement([{ ...hold, history: [debit, { ...credit, journalId: null }] }]),
    ).toMatchObject({ chargebacks: '100.00', net: '-2.00' });
    expect(cardMovement([{ ...paid, history: [credit, debit] }])).toEqual({
      deposited: '98.00',
      chargebacks: '100.00',
      recoveries: '100.00',
      net: '98.00',
    });
  });
  it('requires posting rights and an additional payment grant for chargebacks', () => {
    const rights = ['travel.ticketing.collect', 'accounting.journal.post', 'travel.ticketing.pay'];
    expect(cardAccess(rights, false, true).allow('dispute')).toBe(false);
    expect(cardAccess(rights, true, false).allow('chargeback')).toBe(false);
    expect(cardAccess(rights, true, false).allow('recovery')).toBe(true);
    expect(cardAccess(rights, true, true).allow('chargeback')).toBe(true);
    expect(cardAccess(['travel.ticketing.collect'], true, true).settle).toBe(false);
  });
  it('permits a chargeback only after a confirmed payout, and recovery only on a chargeback', () => {
    expect(cardActions(card)).toEqual(['reschedule', 'dispute']);
    expect(cardActions({ ...card, status: 'dispute' })).toEqual(['release']);
    expect(cardActions(paid)).toEqual(['dispute', 'chargeback']);
    expect(cardActions({ ...paid, status: 'dispute' })).toEqual(['release', 'chargeback']);
    expect(cardActions({ ...paid, status: 'chargeback' })).toEqual(['recovery']);
  });
});
