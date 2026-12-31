import { describe, it, expect } from 'vitest';
import { agentCentreSchema, controlCommandSchema, type TicketParty } from '@erp/contracts';
import { agentStatus, safePhone, utilization } from './agent-model';
import { allocateInOrder } from '../receive-money/amounts';
const p: TicketParty = {
  id: '01937000-0000-7000-8001-000000000001',
  name: 'Test',
  kind: 'agent',
  code: 'A',
  termsDays: 15,
  phone: null,
  creditLimit: '1000',
  outstanding: '750.50',
  overdue: '0',
  active: true,
  availableCredit: '249.50',
  applicableCredits: '0',
};
describe('Agent centre', () => {
  it('keeps the limit separate from advances and handles a zero limit', () => {
    expect(utilization(p)).toBe('75.1');
    expect(utilization({ ...p, creditLimit: '0' })).toBeNull();
    expect(agentStatus({ ...p, overdue: '0.01' })).toBe('Overdue');
    expect(agentStatus({ ...p, availableCredit: '-0.01', overdue: '200' })).toBe('Over limit');
    expect(agentStatus({ ...p, active: false })).toBe('Inactive');
  });
  it('accepts local dialling formats but never URL schemes', () => {
    expect(safePhone('+880 1234-567890')).toBe('tel:+8801234567890');
    expect(safePhone('javascript:123456')).toBeUndefined();
  });
  it('allocates oldest dues exactly once with a partial final receipt', () => {
    expect(
      allocateInOrder(
        [
          { id: '1', remaining: '2500' },
          { id: '1', remaining: '2500' },
          { id: '2', remaining: '1000' },
        ],
        '2900',
      ),
    ).toEqual([
      { itemId: '1', amount: '2500.0000' },
      { itemId: '2', amount: '400.0000' },
    ]);
  });
  it('requires the agent, a reason and a positive maximum for an exception', () => {
    const a = {
      source: p.id,
      operationId: p.id,
      agent: p.id,
      version: 1,
      action: 'agent-request',
      ceiling: '100',
      note: 'Test exception',
    };
    expect(controlCommandSchema.safeParse(a).success).toBe(true);
    expect(controlCommandSchema.safeParse({ ...a, ceiling: '0' }).success).toBe(false);
    expect(controlCommandSchema.safeParse({ ...a, note: ' ' }).success).toBe(false);
    expect(agentCentreSchema.safeParse({ agent: p.id }).success).toBe(false);
  });
});
