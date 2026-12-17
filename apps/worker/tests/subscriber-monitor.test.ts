import { expect, it } from 'vitest';
import { monitorSnapshotSchema, type MonitorSnapshot } from '@erp/contracts';
import { observe, providerState } from '../src/subscriber-monitor';

const now = new Date('2026-12-16T00:00:00Z');
const earlier = '2026-12-15T12:10:00.000Z';
it('distinguishes an empty Supabase list from invalid or missing data', () => {
  for (const backups of [null, []]) {
    expect(providerState({ backups, pitr_enabled: false }, now)).toMatchObject({
      status: 'empty',
      pitr: false,
      completed: 0,
      latest: null,
    });
  }
  for (const data of [
    {},
    { pitr_enabled: true },
    { backups: [{}], pitr_enabled: false },
    { backups: [{ inserted_at: '2029-01-01T00:00:00Z', status: 'COMPLETED' }], pitr_enabled: true },
  ])
    expect(() => providerState(data, now)).toThrow();
});
it('does not let a successful backup hide a more recent failed job or disclose extra metadata', () => {
  const result = providerState(
    {
      backups: [
        { status: 'COMPLETED', inserted_at: earlier, download: 'private-metadata' },
        { status: 'FAILED', inserted_at: now.toISOString() },
      ],
      pitr_enabled: true,
      physical_backup_data: {
        earliest_physical_backup_date_unix: 1700000000,
        latest_physical_backup_date_unix: 1710000000,
      },
    },
    now,
  );
  expect(result).toMatchObject({
    status: 'failed',
    completed: 1,
    latest: earlier,
    windowStart: '2023-11-14T22:13:20.000Z',
  });
  expect(JSON.stringify(result)).not.toContain('private-metadata');
});
it('keeps only state transitions and limits local service history', () => {
  const state: MonitorSnapshot = {
    started: earlier,
    heartbeat: earlier,
    siteMs: null,
    provider: null,
    changes: [],
  };
  const feed = providerState({ backups: null, pitr_enabled: false }, now);
  observe(state, 0, feed, now);
  observe(state, 135, feed, now);
  expect(state.changes).toHaveLength(2);
  for (let n = 0; n < 70; n++)
    observe(state, n % 2 ? 14 : null, feed, new Date(now.getTime() + n * 1000));
  expect(monitorSnapshotSchema.parse(state).changes).toHaveLength(30);
  expect(state.changes[0]?.status).toBe('available');
  expect(state.changes[1]?.status).toBe('unavailable');
});
