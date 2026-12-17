import { afterEach, describe, expect, it, vi } from 'vitest';

// Switching uses the injected server action. The normal sign-out transport
// is a different Next.js alias for each edition and must never be called here.
vi.mock('@/shared/api', () => ({ session: vi.fn(), ApiError: Error }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('local workspace transitions', () => {
  it('keeps session-loss handling active after rejected or interrupted switches', async () => {
    const { isEndingWorkspaceSession, switchWorkspaceView } =
      await import('./end-workspace-session');
    expect(await switchWorkspaceView(() => Promise.resolve(false))).toBe(false);
    expect(isEndingWorkspaceSession()).toBe(false);
    await expect(switchWorkspaceView(() => Promise.reject(new Error('offline')))).rejects.toThrow(
      'offline',
    );
    expect(isEndingWorkspaceSession()).toBe(false);
  });

  it('allows one navigation while requests from the previous view finish', async () => {
    const { isEndingWorkspaceSession, switchWorkspaceView } =
      await import('./end-workspace-session');
    const replace = vi.fn();
    vi.stubGlobal('window', { location: { replace } });
    const change = vi.fn(() => Promise.resolve(true));
    const first = switchWorkspaceView(change);
    expect(isEndingWorkspaceSession()).toBe(true);
    expect(await switchWorkspaceView(change)).toBe(false);
    expect(await first).toBe(true);
    expect(isEndingWorkspaceSession()).toBe(true);
    expect(change).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/workspace');
  });
});
