import { it, expect } from 'vitest';
import { ownerAnswer } from '../app/owner-assistant';
const summary = {
  total: 20,
  active: 14,
  expiring: 3,
  trial: 1,
  suspended: 2,
  expired: 3,
  unpaid: 4,
  openTickets: 2,
};
it('uses only console totals and distinguishes unavailable metrics', () => {
  expect(ownerAnswer('Subscription health', summary)).toContain('Trial · 1');
  expect(
    ownerAnswer('Subscription health', {
      total: 1,
      active: 1,
      expiring: 0,
      unpaid: 0,
      openTickets: 0,
    }),
  ).toContain('Expired · Unavailable');
  expect(ownerAnswer('profit', summary)).toBeUndefined();
});
it('compares subscriber summaries without using company ledger data', () => {
  const months = [
    { month: '2026-11', collected: '9.99', created: 1 },
    { month: '2026-12', collected: '10.10', created: 3 },
  ];
  expect(ownerAnswer('Subscription trend', { ...summary, months })).toContain('RM 0.11');
  expect(ownerAnswer('Subscription trend', summary)).toContain('Two monthly summaries');
});
it('orders owner plan totals by subscriptions', () => {
  expect(
    ownerAnswer('Top plans', {
      ...summary,
      counts: [
        { name: 'B', count: 1 },
        { name: 'A', count: 5 },
      ],
    }),
  ).toContain('A · 5\nB · 1');
});
it('shows separate owner risk counts without assuming missing storage totals', () => {
  expect(ownerAnswer('Risk review', summary)).toContain('Storage usage unavailable');
  expect(ownerAnswer('Risk review', { ...summary, near: 5 })).toContain('limit · 5');
});
it('suggests owner follow-up only from console totals', () => {
  expect(ownerAnswer('What should I check today?', { ...summary, near: 3 })).toContain(
    'storage for 3',
  );
});
