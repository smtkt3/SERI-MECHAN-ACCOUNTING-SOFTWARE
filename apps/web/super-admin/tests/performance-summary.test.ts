import { afterEach, expect, it, vi } from 'vitest';
import { measured, performanceSummary } from '../app/api/control/performance-summary';
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
it('aggregates concurrent console requests without leaking identities and expires idle sessions', async () => {
  vi.stubEnv('LOCALAPPDATA', '');
  vi.useFakeTimers();
  const sessions = Array.from({ length: 1000 }, (_, i) => ({
    verified: i !== 999,
    subject: 'demo-' + String(i),
    last: Date.now(),
    expires: Date.now() + 1800000,
  }));
  const records = [...sessions, requiredFixture(sessions[0])];
  const requests = sessions.map((_, i) => measured(async () => ({ status: i === 7 ? 503 : 200 })));
  const load = measured(async () => {
    const inflight = await performanceSummary(records);
    expect(inflight?.pending).toBe(1000);
    return { status: 200 };
  });
  await Promise.all([...requests, load]);
  const result = await performanceSummary(records);
  expect(result).toMatchObject({ active: 999, pending: 0, requests: 1001, errors: 1 });
  expect(JSON.stringify(result)).not.toContain('demo-');
  vi.advanceTimersByTime(901000);
  expect(await performanceSummary(records)).toMatchObject({ active: 0, requests: 0, errors: 0 });
});
function requiredFixture<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Missing required fixture');
  return value;
}
