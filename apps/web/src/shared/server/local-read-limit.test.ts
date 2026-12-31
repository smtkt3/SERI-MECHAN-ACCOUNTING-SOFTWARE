import { afterEach, describe, expect, it, vi } from 'vitest';
import { localPasswordGrant, ReadSlots, workspaceFetch } from './local-read-limit';

function latch<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('local read admission', () => {
  it('recovers a cold membership read once under the same deadline and rechecks the session', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', send);
    const active = vi.fn(async () => true);
    const init = { signal: AbortSignal.timeout(3000) };
    const url = 'http://127.0.0.1:3001/api/v1/me/companies';
    expect((await workspaceFetch(url, init, true, active, true)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
    expect(active).toHaveBeenCalledTimes(2);
    send.mockResolvedValueOnce(new Response(null, { status: 500 }));
    active.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await workspaceFetch(url, init, true, active, true)).status).toBe(401);
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('never repeats denials, throttled reads, writes, unrelated reads or hosted requests', async () => {
    const url = 'http://127.0.0.1:3001/api/v1/me/permissions';
    const active = async () => true;
    const init = { signal: AbortSignal.timeout(3000) };
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', send);
    for (const status of [401, 403, 429]) {
      send.mockResolvedValueOnce(new Response(null, { status }));
      expect((await workspaceFetch(url, init, true, active, true)).status).toBe(status);
    }
    send.mockResolvedValue(new Response(null, { status: 503 }));
    await workspaceFetch(url, { ...init, method: 'POST' }, true, active, true);
    await workspaceFetch(url, init, false, active, true);
    await workspaceFetch(url + '/other', init, true, active, true);
    await workspaceFetch(url, init, true, active);
    expect(send).toHaveBeenCalledTimes(7);
  });
  it('limits password exchanges separately and never starts a cancelled or duplicate grant', async () => {
    const gate = latch<undefined>();
    const controller = new AbortController();
    const signal = new AbortController().signal;
    const pending = vi.fn(() => gate.promise);
    const blocked = vi.fn(async () => 'abandoned');
    const first = localPasswordGrant(signal, pending);
    const second = localPasswordGrant(signal, pending);
    const cancelled = localPasswordGrant(controller.signal, blocked);
    const next = vi.fn(async () => 'separate session');
    const waiting = localPasswordGrant(signal, next);
    expect(pending).toHaveBeenCalledTimes(2);
    expect(next).not.toHaveBeenCalled();
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    gate.resolve(undefined);
    await Promise.all([first, second]);
    expect(await waiting).toBe('separate session');
    expect(next).toHaveBeenCalledTimes(1);
    expect(blocked).not.toHaveBeenCalled();
  });
  it('bounds simultaneous reads, preserves order and releases a failed slot', async () => {
    const queue = new ReadSlots(2);
    const signal = new AbortController().signal;
    const gate = latch<undefined>();
    const order: number[] = [];
    const results = Array.from({ length: 6 }, (_, i) =>
      queue.run(signal, async () => {
        order.push(i);
        await gate.promise;
        if (i === 0) throw Error('read failed');
        return i;
      }),
    );
    expect(order).toEqual([0, 1]);
    gate.resolve(undefined);
    expect((await Promise.allSettled(results)).map((r) => r.status)).toEqual([
      'rejected',
      ...Array<string>(5).fill('fulfilled'),
    ]);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('discards abandoned and expired waits without losing the slot', async () => {
    const queue = new ReadSlots(1);
    const a = new AbortController();
    const signal = new AbortController().signal;
    const gate = latch<undefined>();
    const running = queue.run(signal, () => gate.promise);
    const skip = vi.fn(async () => false);
    const abandoned = queue.run(a.signal, skip);
    const after = queue.run(signal, async () => true);
    a.abort();
    await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
    expect(skip).not.toHaveBeenCalled();
    gate.resolve(undefined);
    await running;
    await expect(after).resolves.toBe(true);
  });
  it('keeps commands and hosted requests outside the queue and rechecks a waiting identity', async () => {
    const url = new URL('http://127.0.0.1:3001/api/v1/me');
    const gate = latch<Response>();
    const send = vi.fn<typeof fetch>(async (_url, options) =>
      options?.method === 'GET' ? gate.promise : new Response(),
    );
    vi.stubGlobal('fetch', send);
    const current = vi.fn(async () => true);
    const signal = new AbortController().signal;
    const get = { signal, method: 'GET' };
    const busy = Array.from({ length: 4 }, () => workspaceFetch(url, get, true, current));
    const revoked = vi.fn(async () => false);
    const waiting = workspaceFetch(url, get, true, revoked);
    await workspaceFetch(url, { signal, method: 'POST' }, true, current);
    await workspaceFetch(url, { signal }, false, current);
    expect(revoked).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(6);
    gate.resolve(new Response());
    await Promise.all(busy);
    expect((await waiting).status).toBe(401);
    expect(send).toHaveBeenCalledTimes(6);
  });
});
