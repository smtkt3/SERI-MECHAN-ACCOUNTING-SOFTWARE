import { it, expect } from 'vitest';
import { scaleBudget, recommendation } from '../src/scale-budget';
const plan = {
  maxConnections: 40,
  reserved: 10,
  api: { replicas: 2, ceiling: 4, pool: 8 },
  workers: { replicas: 1, pool: 4 },
  admin: { replicas: 1, pool: 2 },
  web: { replicas: 2, sharedSessions: true },
};
it('budgets pools across roles and fails closed before another replica', () => {
  expect(scaleBudget(plan)).toEqual({ spare: 8, ceiling: 3, apiSlots: 8 });
  expect(() => scaleBudget({ ...plan, maxConnections: 20 })).toThrow('database budget');
  expect(() => scaleBudget({ ...plan, web: { replicas: 2, sharedSessions: false } })).toThrow(
    'shared sessions',
  );
  const busy = { waiting: 1, cpu: 79, dbBusy: 34, errors: 0 };
  expect(recommendation(plan, [busy, busy, busy])).toBe('add-one');
  const idle = { waiting: 0, cpu: 22, dbBusy: 12, errors: 0 };
  expect(recommendation(plan, [busy])).toBe('collect');
  expect(recommendation(plan, [busy, idle, idle])).toBe('hold');
  expect(recommendation(plan, Array(10).fill(idle))).toBe('drain-one');
  expect(recommendation({ ...plan, api: { ...plan.api, replicas: 3 } }, [busy, busy, busy])).toBe(
    'at-limit',
  );
  expect(recommendation(plan, [busy, busy, { ...busy, errors: 1 }])).toBe('investigate');
  expect(recommendation(plan, [busy, busy, { ...busy, dbBusy: 85 }])).toBe('investigate');
});
