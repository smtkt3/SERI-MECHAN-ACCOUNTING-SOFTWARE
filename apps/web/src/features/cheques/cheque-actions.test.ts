import { describe, expect, it } from 'vitest';
import { chequeEventSchema, emptyAccess, type ChequeRecord } from '@erp/contracts';
import {
  availableActions,
  canPrintCheque,
  chequePageTotals,
  canRecordCheque,
  chequeMoney,
  chequeStatus,
  eventMinimum,
  journalLabel,
} from './cheque-actions';
const cheque = {
  kind: 'payment',
  chequeDate: '2026-12-27',
  entryDate: '2026-12-24',
  deposited: false,
} as ChequeRecord;
describe('Cheque register', () => {
  it('limits actions to valid states for all registers', () => {
    expect(chequeStatus(cheque)).toBe('issued');
    expect(availableActions(cheque)).toEqual(['clear', 'bounce', 'cancel']);
    expect(availableActions({ ...cheque, kind: 'deposit' })).toEqual(['clear', 'bounce']);
    expect(availableActions({ ...cheque, kind: 'receive' })).toEqual(['cancel']);
    expect(availableActions({ ...cheque, kind: 'receive', deposited: true })).toEqual([]);
    expect(availableActions({ ...cheque, status: 'cleared' })).toEqual(['bounce']);
    expect(availableActions({ ...cheque, status: 'bounced' })).toEqual([]);
    expect(availableActions({ ...cheque, status: 'cancelled' })).toEqual([]);
  });
  it('requires the current register grant and write permission', () => {
    const sectionAccess = { ...emptyAccess(), version: 1 };
    sectionAccess.scope = 'company';
    sectionAccess.sections['/cheque-payment'] = ['view', 'create'];
    sectionAccess.sections['/cheque-deposit'] = ['view'];
    const caps = {
      permissions: ['accounting.ledger.read', 'accounting.journal.create'],
      roles: [],
      sectionAccess,
    };
    expect(canRecordCheque(caps, 'payment')).toBe(true);
    expect(canRecordCheque(caps, 'deposit')).toBe(false);
    expect(canRecordCheque({ ...caps, roles: ['external_auditor'] }, 'payment')).toBe(false);
    expect(canRecordCheque({ ...caps, permissions: ['accounting.ledger.read'] }, 'payment')).toBe(
      false,
    );
  });
  it('permits printing only the authorized cheque register', () => {
    const sectionAccess = { ...emptyAccess(), version: 1 };
    sectionAccess.scope = 'company';
    sectionAccess.sections['/cheque-payment'] = ['view', 'print'];
    sectionAccess.sections['/cheque-receive'] = ['view'];
    const caps = { permissions: ['accounting.ledger.read'], sectionAccess };
    expect(canPrintCheque(caps, 'payment')).toBe(true);
    expect(canPrintCheque(caps, 'receive')).toBe(false);
    expect(canPrintCheque(caps, 'deposit')).toBe(false);
    expect(canPrintCheque({ ...caps, permissions: [] }, 'payment')).toBe(false);
  });
  it('totals only displayed face values, preserving precision and distinct currencies', () => {
    expect(
      chequePageTotals([
        { currency: 'MYR', amount: '9007199254740993.0040' },
        { currency: 'BDT', amount: '2500' },
        { currency: 'MYR', amount: '1.01' },
      ]),
    ).toEqual([
      { currency: 'MYR', amount: '9,007,199,254,740,994.0140' },
      { currency: 'BDT', amount: '2,500.00' },
    ]);
  });
  it('requests a posted reversal only when a cleared cheque bounces', () => {
    expect(journalLabel(cheque, 'cancel')).toBe('');
    expect(journalLabel(cheque, 'bounce')).toBe('');
    expect(journalLabel({ ...cheque, status: 'cleared' }, 'bounce')).toMatch(/reversal/);
    expect(journalLabel(cheque, 'clear')).toBe('Posted journal number');
    const event = {
      action: 'clear',
      id: '01937000-0000-7000-8000-000000000001',
      operationId: '01937000-0000-7000-8000-000000000002',
      kind: 'payment',
      date: '2026-12-31',
      reference: 'ABC',
      reason: 'Bank cleared',
    };
    expect(chequeEventSchema.safeParse(event).success).toBe(false);
    expect(chequeEventSchema.safeParse({ ...event, journalNumber: 'J-0001' }).success).toBe(true);
  });
  it('retains posted precision and respects the dated instrument', () => {
    expect(chequeMoney('1382.0040')).toBe('1,382.0040');
    expect(chequeMoney('1382.0000')).toBe('1,382.00');
    expect(eventMinimum(cheque, 'cancel')).toBe(cheque.entryDate);
    expect(eventMinimum(cheque, 'clear')).toBe(cheque.chequeDate);
    expect(eventMinimum(cheque, 'bounce')).toBe(cheque.chequeDate);
    expect(eventMinimum({ ...cheque, entryDate: '2026-12-29' }, 'clear')).toBe('2026-12-29');
  });
});
