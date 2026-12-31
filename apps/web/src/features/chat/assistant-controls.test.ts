import { expect, it } from 'vitest';
import { settings } from '../../shared/assistant-controls';
import { mayAsk } from './seri-insights';
it('stores only UI choices and never promotes section permissions', () => {
  const choice = { model: false, recent: false, alerts: false };
  expect(settings(JSON.stringify({ ...choice, role: 'Owner', token: 'test' }))).toEqual(choice);
  expect(settings('malformed').model).toBe(true);
  expect(
    mayAsk({
      permissions: ['travel.reporting.read'],
      sectionAccess: {
        version: 1,
        sections: {},
        privateFields: [],
        scope: 'company',
        expiresAt: null,
      },
    }),
  ).toBe(false);
});
