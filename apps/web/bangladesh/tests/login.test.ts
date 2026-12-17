import { beforeEach, describe, expect, it, vi } from 'vitest';
import { displayGeneration, viewCookie } from '../records/mode';
import { enter } from '../ui-test/identity';

const local = vi.hoisted(() => ({
  signIn: vi.fn(),
  logout: vi.fn(),
  workspace: vi.fn(),
  jar: new Map<string, string>(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (key: string) => ({ value: local.jar.get(key) }),
    set: (key: string, value: string) => local.jar.set(key, value),
  }),
}));
vi.mock('../../src/shared/server/session', () => ({
  signIn: local.signIn,
  logout: local.logout,
}));
vi.mock('../../src/shared/server/client-demo', () => ({ setClientDemo: vi.fn() }));
vi.mock('../app/backend', () => ({ checkLocal: vi.fn(), workspace: local.workspace }));

describe('Bangladesh local sign-in landing view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    local.jar.clear();
    local.signIn.mockResolvedValue({ generation: 'session' });
    local.workspace.mockResolvedValue({ session: { generation: 'session' } });
  });

  it.each(['bd-admin', ' BD-Admin@bd.serimechan.localhost '])(
    'opens verified company records for %s only in this session',
    async (login) => {
      expect(await enter(login, 'test')).toBe(true);
      expect(local.signIn).toHaveBeenCalledWith('bd-admin@bd.serimechan.localhost', 'test');
      expect(local.workspace).toHaveBeenCalledWith('session');
      expect(await displayGeneration('session')).toBe('records.session');
      expect(await displayGeneration('other')).toBe('other');
    },
  );

  it.each([
    'bd-payroll-reviewer',
    'bd-payroll-treasury',
    'bd-voucher-reviewer-1',
    'bd-voucher-reviewer-2',
  ])('keeps the walkthrough as the first page for %s', async (login) => {
    local.jar.set(viewCookie, 'previous');
    expect(await enter(login, 'test')).toBe(true);
    expect(await displayGeneration('session')).toBe('session');
    expect(local.workspace).toHaveBeenCalledWith('session');
  });

  it('does not select company records when login fails', async () => {
    local.signIn.mockResolvedValue(null);
    expect(await enter('bd-admin', 'test')).toBe(false);
    expect(local.workspace).not.toHaveBeenCalled();
    expect(local.jar.has(viewCookie)).toBe(false);
  });

  it.each(['missing', 'changed', 'denied'])(
    'ends the sign-in when company membership is %s',
    async (reason) => {
      if (reason === 'denied') local.workspace.mockRejectedValue(new Error('Denied'));
      else
        local.workspace.mockResolvedValue(
          reason === 'missing' ? null : { session: { generation: 'other' } },
        );
      expect(await enter('bd-admin', 'test')).toBe(false);
      expect(local.logout).toHaveBeenCalledWith('session');
      expect(local.jar.has(viewCookie)).toBe(false);
    },
  );
});
