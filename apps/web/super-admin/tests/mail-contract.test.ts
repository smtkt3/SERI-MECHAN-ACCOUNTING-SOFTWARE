import { it, expect } from 'vitest';
import { mailRequest, mailView } from '../app/mail-contract';
it('limits schedules to owner test slots and strips provider IDs', () => {
  const schedule = { MY: ['09:00'], BD: ['18:00'], Admin: [] };
  const body = { action: 'localBriefing', schedule };
  expect(mailRequest.safeParse(body).success).toBe(true);
  for (const v of [
    { ...body, recipient: 'other@example.test' },
    { ...body, schedule: { ...schedule, MY: ['02:00'] } },
    { ...body, cc: [] },
  ])
    expect(mailRequest.safeParse(v).success).toBe(false);
  expect(
    mailView.parse({
      schedule,
      running: true,
      last: {
        MY: null,
        BD: null,
        Admin: { id: 'private', status: 'Accepted', slot: 'trial', at: new Date().toISOString() },
      },
    }).last.Admin,
  ).not.toHaveProperty('id');
});
