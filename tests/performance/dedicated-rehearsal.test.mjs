import { describe, it, expect } from 'vitest';
import { checkEnvironment, workerProfile } from './dedicated-rehearsal.mjs';
import { concurrency } from './scale-http.mjs';

describe('dedicated scale runner boundaries', () => {
  const linux = {
    platform: 'linux',
    socket: 'unix:///var/run/docker.sock',
    active: '',
    cpu: 16,
    memory: 32 * 1024 ** 3,
  };
  it('does not use shared Docker or application credentials', () => {
    for (const variable of [
      'DATABASE_URL',
      'DIRECT_DATABASE_URL',
      'PGHOST',
      'PGSERVICE',
      'PGPASSWORD',
      'DOCKER_HOST',
      'DOCKER_CONTEXT',
      'ERP_SUBSCRIPTIONS_HOSTED',
      'SUPABASE_URL',
      'SM_SCALE_DIST',
      'NODE_OPTIONS',
      'NODE_PATH',
      'DOTENV_CONFIG_PATH',
      'SM_ADMIN_GATE',
    ]) {
      expect(() => checkEnvironment({ [variable]: 'configured' })).toThrow();
    }
    expect(() => checkEnvironment({ PATH: '/usr/bin' })).not.toThrow();
  });
  it('refuses occupied runners, nonlocal sockets and undersized profiles', () => {
    for (const bad of [
      { active: 'existing' },
      { socket: 'ssh://other' },
      { platform: 'win32' },
      { cpu: 15 },
      { memory: 1024 },
    ]) {
      expect(() => workerProfile({ ...linux, ...bad })).toThrow();
    }
    const layout = workerProfile(linux);
    expect(layout.MY.generator).not.toBe(layout.BD.generator);
  });
  it('uses concurrent server intervals, never scheduled request totals', () => {
    const overlap = Array.from({ length: 1000 }, (_, i) => ['5', i, i + 1001]);
    expect(concurrency(overlap)).toEqual({ apiRequests: 1000, peakInFlight: 1000 });
    expect(
      concurrency([
        ['5', 4, 8],
        ['5', 8, 9],
        ['5', 6, 7],
        ['5', 10, 11],
      ]),
    ).toEqual({ apiRequests: 4, peakInFlight: 2 });
    expect(
      concurrency([
        ['5', 1, 2],
        ['5', 2, 3],
      ]),
    ).toEqual({ apiRequests: 2, peakInFlight: 1 });
    expect(concurrency([])).toEqual({ apiRequests: 0, peakInFlight: 0 });
  });
});
