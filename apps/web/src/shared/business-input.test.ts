import { describe, expect, it } from 'vitest';
import { ticketSaleDraftSchema, financialStatementsQuerySchema } from '@erp/contracts';
import { normalizeBusinessInput } from './business-input';
describe('receipt inputs and statement filters', () => {
  it('keeps identifiers lossless and rejects invalid input', () => {
    const schema = ticketSaleDraftSchema.shape;
    expect(schema.pnr.parse('  a1zb90 ')).toBe('A1ZB90');
    for (const p of ['ABC-12', '1234567', 'A B', ''])
      expect(schema.pnr.safeParse(p).success).toBe(false);
    const ticket = schema.lines.element.shape.ticketNumber;
    expect(ticket.parse('0012345678901')).toBe('0012345678901');
    for (const n of ['00123456789012', '1e+13', '1234567'])
      expect(ticket.safeParse(n).success).toBe(false);
  });
  it('normalizes names and preserves technical fields', () => {
    expect(normalizeBusinessInput('Passenger 1', '  élise   ঢাকা  ', true)).toBe('ÉLISE ঢাকা');
    for (const k of ['Bank reference', 'Email', 'Password', 'Find agent', 'Username', 'Website'])
      expect(normalizeBusinessInput(k, 'aB+c')).toBe('aB+c');
  });
  it('bounds and validates statement pagination', () => {
    const q = {
      from: '2026-01-01',
      to: '2026-12-31',
      detail: 'cash',
      line: 'tax',
      period: 'current',
    };
    expect(financialStatementsQuerySchema.safeParse(q).success).toBe(true);
    for (const page of ['-1', '0', '01', '1.5', '1000000'])
      expect(financialStatementsQuerySchema.safeParse({ ...q, page }).success).toBe(false);
    expect(financialStatementsQuerySchema.safeParse({ ...q, detail: undefined }).success).toBe(
      false,
    );
  });
});
