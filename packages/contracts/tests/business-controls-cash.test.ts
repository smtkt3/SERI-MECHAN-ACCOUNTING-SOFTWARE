import { describe, expect, it } from 'vitest';
import { controlCommandSchema, controlResultSchema } from '../src/business-controls';
const id = '01937000-0000-7000-8000-000000000001';
const day = '2026-12-27';
describe('Daily cash contract', () => {
  it('accepts whole cents including padded zeroes but rejects fractional cash counts', () => {
    const count = {
      operationId: id,
      source: id,
      version: 0,
      note: '',
      action: 'count',
      day,
      staff: id,
      stamp: 'a'.repeat(32),
    };
    for (const counted of ['0', '0.5', '10.51', '12.5000'])
      expect(controlCommandSchema.safeParse({ ...count, counted }).success).toBe(true);
    for (const counted of ['12.529', '10.0001', '-1', '1e2'])
      expect(controlCommandSchema.safeParse({ ...count, counted }).success).toBe(false);
  });
  it('returns signed corrections and preserves sub-cent variance', () => {
    const row = {
      id,
      name: 'Cash',
      version: 1,
      note: '',
      staff: id,
      day,
      maker: id,
      state: 'In review',
      stamp: 'a'.repeat(32),
      opening: '10',
      received: '200',
      paid: '50',
      adjustment: '-30.0030',
      expected: '129.9970',
      counted: '130',
      variance: '0.0030',
    };
    const result = controlResultSchema.parse({
      area: 'daily-cash',
      actor: id,
      today: day,
      staff: [],
      events: [],
      rows: [row],
    });
    expect(result.rows[0]).toEqual(row);
  });
});
