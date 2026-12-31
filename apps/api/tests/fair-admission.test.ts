import { it, expect, vi, afterEach } from 'vitest';
import { FairAdmission } from '../src/core/database/fair-admission';
function blocker() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}
afterEach(() => {
  vi.useRealTimers();
});
it('bounds active jobs, serves other companies and releases a failed slot without retries', async () => {
  const queue = new FairAdmission(2, 1, 2000);
  const seen: string[] = [];
  const release = blocker();
  const first = queue.run('a', async () => {
    seen.push('a');
    await release.promise;
    throw Error('uncertain');
  });
  const later = queue.run('a', async () => {
    seen.push('later');
  });
  await queue.run('b', async () => {
    seen.push('b');
  });
  expect(seen).toEqual(['a', 'b']);
  expect(queue.snapshot()).toMatchObject({ pending: 1, running: 1 });
  release.resolve();
  await expect(first).rejects.toThrow('uncertain');
  await later;
  expect(seen).toEqual(['a', 'b', 'later']);
  expect(queue.snapshot()).toMatchObject({ pending: 0, running: 0, completed: 2, failed: 1 });
});
it('expires and rejects queued work before it can touch the pool', async () => {
  vi.useFakeTimers();
  const queue = new FairAdmission(1, 1, 30, 4, 1);
  const release = blocker();
  const first = queue.run('a', () => release.promise);
  const work = vi.fn(async () => 1);
  const waiting = expect(queue.run('a', work)).rejects.toMatchObject({ statusCode: 429 });
  await expect(queue.run('a', work)).rejects.toMatchObject({ code: 'CAPACITY_BUSY' });
  await vi.advanceTimersByTimeAsync(31);
  await waiting;
  release.resolve();
  await first;
  expect(work).not.toHaveBeenCalled();
  expect(queue.snapshot()).toMatchObject({ pending: 0, running: 0, rejected: 2 });
});
it('rotates eligible tenants and preserves order within each lane', async () => {
  const queue = new FairAdmission(1, 1, 10000);
  const order: number[] = [];
  await Promise.all(
    ['a', 'a', 'a', 'b', 'c', 'c'].map((key, n) =>
      queue.run(key, async () => {
        order.push(n);
      }),
    ),
  );
  expect(order).toEqual([0, 3, 4, 1, 5, 2]);
});
it('drains 1000 synthetic callers with bounded concurrency and no duplicate execution', async () => {
  const q = new FairAdmission(8, 1, 30000);
  const ids = new Set<number>(),
    active = new Set<string>();
  let high = 0;
  const jobs = Array.from({ length: 1000 }, (_, i) => {
    const tenant = 'agency-' + String(i % 100);
    return q.run(tenant + '/company', async () => {
      if (active.has(tenant) || ids.has(i)) throw Error('duplicate or overlap');
      active.add(tenant);
      ids.add(i);
      high = Math.max(high, active.size);
      await Promise.resolve();
      active.delete(tenant);
      return i;
    });
  });
  expect(q.snapshot()).toMatchObject({ pending: 992, running: 8 });
  expect(q.tenantLoad('agency-1')).toEqual({ queued: 9, posting: 1 });
  expect(await Promise.all(jobs)).toEqual(Array.from({ length: 1000 }, (_, i) => i));
  expect(ids.size).toBe(1000);
  expect(high).toBe(8);
  expect(q.snapshot()).toMatchObject({
    pending: 0,
    running: 0,
    completed: 1000,
    rejected: 0,
    failed: 0,
  });
});

it.each([false, true])(
  'lends idle permits and reclaims both quotas without preemption (reverse %s)',
  async (reverse) => {
    const posts = new FairAdmission(2, 1, 12000);
    const reads = new FairAdmission(2, 2, 6000);
    FairAdmission.share(posts, reads);
    const [busy, other] = reverse ? ([reads, posts] as const) : ([posts, reads] as const);
    const release = blocker();
    const hold = blocker();
    const first = busy.run('a', () => release.promise);
    const work = ['b', 'c', 'd'].map((key) => busy.run(key, () => hold.promise));
    expect(busy.snapshot()).toMatchObject({ running: 3, pending: 1 });
    const waiting = ['e', 'f'].map((key) => other.run(key, () => hold.promise));
    expect(other.snapshot()).toMatchObject({ running: 1, pending: 1 });
    release.resolve();
    await first;
    expect(other.snapshot()).toMatchObject({ running: 2, pending: 0 });
    expect(busy.snapshot()).toMatchObject({ running: 2, pending: 1 });
    hold.resolve();
    await Promise.all([...work, ...waiting]);
    expect(other.snapshot()).toMatchObject({ running: 0, completed: 2 });
    expect(busy.snapshot()).toMatchObject({ running: 0, completed: 4 });
  },
);

it('returns borrowed capacity after a failure while preserving lane serialization and expiry', async () => {
  vi.useFakeTimers();
  const posts = new FairAdmission(2, 1, 12000);
  const reads = new FairAdmission(2, 2, 6000);
  FairAdmission.share(posts, reads);
  const release = blocker();
  const fail = blocker();
  const jobs = ['a', 'b'].map((key) => posts.run(key, () => release.promise));
  const slow = posts.run('c', async () => {
    await fail.promise;
    throw Error('uncertain');
  });
  const blocked = vi.fn(async () => true);
  const same = expect(posts.run('a', blocked)).rejects.toMatchObject({ statusCode: 429 });
  const one = reads.run('d', () => release.promise);
  const waiting = expect(reads.run('e', blocked)).rejects.toMatchObject({ statusCode: 429 });
  await vi.advanceTimersByTimeAsync(6000);
  await waiting;
  expect(posts.snapshot()).toMatchObject({ running: 3, pending: 1 });
  const next = reads.run('f', () => release.promise);
  fail.resolve();
  await expect(slow).rejects.toThrow('uncertain');
  expect(reads.snapshot()).toMatchObject({ running: 2, pending: 0 });
  await vi.advanceTimersByTimeAsync(6000);
  await same;
  expect(blocked).not.toHaveBeenCalled();
  release.resolve();
  await Promise.all([...jobs, one, next]);
  expect(posts.snapshot()).toMatchObject({ failed: 1, completed: 2, rejected: 1 });
});

it('bounds combined work across asymmetric quotas and never lends the last permit', async () => {
  const posts = new FairAdmission(3, 1, 12000);
  const reads = new FairAdmission(2, 2, 6000);
  FairAdmission.share(posts, reads);
  expect(() => {
    FairAdmission.share(posts, reads);
  }).toThrow('unpaired');
  const work = async () => {
    expect(posts.snapshot().running + reads.snapshot().running).toBeLessThanOrEqual(5);
    await Promise.resolve();
  };
  const jobs = Array.from({ length: 1000 }, (_, n) =>
    (n < 500 ? posts : reads).run('key' + String(n), work),
  );
  expect(posts.snapshot().running).toBe(4);
  expect(reads.snapshot().running).toBe(1);
  await Promise.all(jobs);
  expect(posts.snapshot().completed).toBe(500);
  expect(reads.snapshot().completed).toBe(500);
});
