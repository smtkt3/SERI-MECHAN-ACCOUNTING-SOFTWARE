import { Logger } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import type { ApiConfigService } from '../src/config/api-config.service';
import type { DatabaseLifecycleService } from '../src/core/database/database-lifecycle.service';
import { SubscriptionRepository } from '../src/modules/platform/infrastructure/subscription.repository';

function operator(pool: object | null, databasePoolMax = 10) {
  return new SubscriptionRepository(
    { getPool: () => pool } as unknown as DatabaseLifecycleService,
    { databasePoolMax } as ApiConfigService,
  );
}

it.each([
  [1, 1],
  [3, 3],
  [10, 4],
])('bounds operator connection startup with a pool limit of %i', async (limit, expected) => {
  const releases: (() => void)[] = [];
  const connect = vi.fn(async () => {
    const release = vi.fn();
    releases.push(release);
    return { release };
  });
  const query = vi.fn();
  const starting = operator({ connect, query }, limit).onApplicationBootstrap();
  // All checkouts start before the first one returns to the pool.
  expect(connect).toHaveBeenCalledTimes(expected);
  await starting;
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
  expect(query).not.toHaveBeenCalled();
});

it('releases available connections and logs only counts when a connection fails', async () => {
  const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
  try {
    const release = vi.fn();
    const connect = vi.fn(async () => ({ release })).mockRejectedValueOnce(new Error('private'));
    await operator({ connect }, 2).onApplicationBootstrap();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      { event: 'database.operator.startup.incomplete', target: 2, failed: 1 },
      SubscriptionRepository.name,
    );
  } finally {
    warn.mockRestore();
  }
});

it('preserves liveness when no database is configured', async () => {
  await expect(operator(null).onApplicationBootstrap()).resolves.toBeUndefined();
});
