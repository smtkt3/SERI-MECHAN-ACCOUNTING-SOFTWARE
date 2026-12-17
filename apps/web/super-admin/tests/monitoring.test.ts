import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { operatorDefaults } from '@erp/contracts';
import { evaluate, statusReport, type Monitor } from '../app/monitoring';
import { readMonitor } from '../app/api/control/read-monitor';

const snapshotFile = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('node:fs/promises', () => ({ readFile: snapshotFile }));
afterEach(() => {
  vi.unstubAllEnvs();
});

it('accepts only the current desktop run and rejects private fields in snapshots', async () => {
  const run = randomUUID();
  const snapshot = report().snapshot;
  vi.stubEnv('ERP_MONITOR_RUN', run);
  vi.stubEnv('LOCALAPPDATA', 'synthetic');
  snapshotFile
    .mockResolvedValueOnce(JSON.stringify({ run, snapshot }))
    .mockResolvedValueOnce(JSON.stringify({ run: randomUUID(), snapshot }))
    .mockResolvedValueOnce(JSON.stringify({ run, snapshot: { ...snapshot, operator: 'private' } }))
    .mockRejectedValueOnce(new Error('No worker output'));
  expect(await readMonitor()).toEqual(snapshot);
  expect(await readMonitor()).toBeNull();
  expect(await readMonitor()).toBeNull();
  expect(await readMonitor()).toBeNull();
});

const current = '2026-12-16T10:00:00.000Z';
const targets = operatorDefaults.backups;
function report(): Monitor {
  return {
    panel: {
      name: 'Private operator name',
      role: 'Owner',
      checkedAt: current,
      idleMinutes: 30,
      dbMs: 23,
      team: [],
      tickets: [],
      history: [],
      more: false,
      clients: [],
      methods: [],
      records: [],
    },
    authMs: 34,
    latency: 423,
    outages: 0,
    uptime: 540,
    snapshot: {
      heartbeat: current,
      started: current,
      siteMs: 0,
      changes: [],
      provider: {
        status: 'available',
        checkedAt: current,
        latest: current,
        completed: 1,
        pitr: false,
        windowStart: null,
        windowEnd: null,
      },
    },
  };
}
it('flags a stale worker, provider or recovery window without turning unknown status into success', () => {
  const sample = report();
  expect(evaluate(sample, targets)).toMatchObject({
    worker: true,
    site: true,
    state: 'Available',
    health: [],
  });
  sample.panel.checkedAt = '2026-12-16T10:01:30Z';
  expect(evaluate(sample, targets)).toMatchObject({ worker: false, site: false, state: 'Stale' });
  if (sample.snapshot) sample.snapshot.heartbeat = sample.panel.checkedAt = '2026-12-16T11:00:00Z';
  expect(evaluate(sample, targets)).toMatchObject({ worker: true, state: 'Stale' });
  sample.snapshot = null;
  expect(evaluate(sample, targets)).toMatchObject({ worker: false, state: 'Unknown' });
});
it('keeps retention, expiry, drill and failed job alerts separate from provider availability', () => {
  const sample = report();
  const details = {
    actor: 'Secret',
    at: current,
    reference: 'Internal-reference',
    outcome: 'Succeeded' as const,
    completed: current,
  };
  sample.panel.records.push(
    { ...details, kind: 'Database', retainedUntil: '2026-12-17' },
    { ...details, kind: 'Files', outcome: 'Failed' },
    { ...details, kind: 'Restore drill', completed: '2026-01-01T00:00:00Z' },
  );
  const result = statusReport(sample, targets);
  expect(result.operatorEvidence.map((x) => x.status)).toEqual([
    'Short retention',
    'Failed',
    'Overdue',
  ]);
  expect(result.providerStatus).toBe('Available');
  expect(JSON.stringify(result)).not.toMatch(/Private operator|Internal-reference|Secret/);
  sample.panel.checkedAt = '2026-12-18T00:00:00Z';
  expect(statusReport(sample, targets).operatorEvidence[0]?.status).toBe('Expired');
});
it('checks each service independently and respects saved backup targets', () => {
  const sample = report();
  sample.authMs = null;
  if (sample.snapshot?.provider) {
    sample.snapshot.provider.latest = '2026-12-15T09:00:00Z';
    sample.snapshot.siteMs = null;
  }
  expect(evaluate(sample, targets).health).toHaveLength(2);
  expect(evaluate(sample, targets).state).toBe('Overdue');
  expect(evaluate(sample, { ...targets, intervalHours: 36 }).state).toBe('Available');
});
