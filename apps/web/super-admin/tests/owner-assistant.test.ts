import { it, expect } from 'vitest';
import { ownerAnswer, ownerAlerts } from '../app/owner-assistant';
it('keeps the admin answers on the subscription dashboard', () => {
  const figures = { total: 12, active: 7, expiring: 2, unpaid: 3, openTickets: 4 };
  expect(ownerAnswer('Active businesses', figures)).toContain('7 of 12');
  expect(ownerAlerts(figures)).toContain('unpaid subscriptions (3)');
  expect(ownerAnswer('Ticket sales', figures)).toBeUndefined();
  expect(ownerAnswer('Support', figures)).toContain('4');
});
