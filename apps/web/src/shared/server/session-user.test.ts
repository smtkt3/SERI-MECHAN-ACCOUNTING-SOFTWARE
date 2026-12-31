import { describe, expect, it, vi } from 'vitest';
import { readSessionUser } from './session-user';

describe('read-only session verification', () => {
  it.each([0, 502, 503, 504])(
    'rechecks an interrupted provider lookup (%s) exactly once',
    async (status) => {
      const read = vi
        .fn()
        .mockResolvedValueOnce({ error: { status } })
        .mockResolvedValueOnce({ error: null });
      await expect(readSessionUser(read, async () => true)).resolves.toEqual({ error: null });
      expect(read).toHaveBeenCalledTimes(2);
    },
  );
  it.each([401, 403, 429])(
    'never repeats an explicit denial or rate limit (%s)',
    async (status) => {
      const read = vi.fn().mockResolvedValue({ error: { status } });
      await expect(readSessionUser(read, async () => true)).resolves.toEqual({ error: { status } });
      expect(read).toHaveBeenCalledTimes(1);
    },
  );
  it('stops when the session changes during recovery', async () => {
    const read = vi.fn().mockResolvedValue({ error: { status: 0 } });
    await expect(readSessionUser(read, async () => false)).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('fails closed after the second interruption', async () => {
    const read = vi.fn().mockResolvedValue({ error: { status: 0 } });
    await expect(readSessionUser(read, async () => true)).rejects.toMatchObject({
      stage: 'user',
      rechecked: true,
    });
    expect(read).toHaveBeenCalledTimes(2);
  });
});
