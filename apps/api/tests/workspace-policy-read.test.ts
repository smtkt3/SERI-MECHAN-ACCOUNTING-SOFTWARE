import { randomUUID } from 'node:crypto';
import { Prisma } from '@erp/database';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { DatabaseLifecycleService } from '../src/core/database/database-lifecycle.service';
import type { ApiConfigService } from '../src/config/api-config.service';
import {
  runWithAuthenticatedContext,
  type AuthenticatedRequestContext,
} from '../src/core/tenancy/authenticated-context';

const scope = {
  tenantId: randomUUID(),
  companyId: randomUUID(),
  actorId: randomUUID(),
  scopeLevel: 'company' as const,
};
function setup(url?: string) {
  const db = new DatabaseLifecycleService({
    databasePoolMax: 7,
    databaseUrl: url,
    nodeEnv: 'test',
  } as ApiConfigService);
  const query = vi.fn(async (_text: string, _values?: unknown[]) => ({ rows: [{ version: 7 }] }));
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query, release }));
  vi.spyOn(db, 'requirePool').mockReturnValue({ connect } as unknown as Pool);
  return { db, query, connect, release };
}

it('binds verified scope before each parameterized policy read and never reuses a decision', async () => {
  const { db, query, connect, release } = setup();
  for (const id of [scope.actorId, randomUUID()]) {
    const result = await db.readWorkspacePolicy({ ...scope, actorId: id }, (read) =>
      read<{ version: number }>(Prisma.sql`SELECT ${id}::uuid`),
    );
    expect(result).toEqual([{ version: 7 }]);
    expect(query.mock.calls.slice(-4)).toEqual([
      ['BEGIN'],
      [
        expect.stringContaining("set_config('app.current_actor_id', $4, true)"),
        [scope.tenantId, 'company', scope.companyId, id],
      ],
      ['SELECT $1::uuid', [id]],
      ['COMMIT'],
    ]);
  }
  expect(connect).toHaveBeenCalledTimes(2);
  expect(release.mock.calls).toEqual([[false], [false]]);
});

it('rolls back a failed policy projection and rejects invalid scope before checkout', async () => {
  const { db, connect, query, release } = setup();
  await expect(
    db.readWorkspacePolicy({ ...scope, scopeLevel: 'branch' }, async () => true),
  ).rejects.toThrow('branchId');
  expect(connect).not.toHaveBeenCalled();
  await expect(
    db.readWorkspacePolicy(scope, async () => {
      throw new Error('policy unavailable');
    }),
  ).rejects.toThrow('policy unavailable');
  expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  expect(release).toHaveBeenCalledWith(false);
});

it('keeps the bound branch and assurance path on the existing Prisma transaction', async () => {
  const { db, connect } = setup();
  const stop = new Error('recheck');
  const guarded = vi.spyOn(db, 'runInTenantTransaction').mockRejectedValue(stop);
  const ctx = {
    userId: scope.actorId,
    tenantId: scope.tenantId,
    companyId: scope.companyId,
  } as AuthenticatedRequestContext;
  await expect(
    runWithAuthenticatedContext(ctx, () => db.readWorkspacePolicy(scope, async () => true)),
  ).rejects.toBe(stop);
  expect(guarded).toHaveBeenCalledWith(scope, expect.any(Function));
  expect(connect).not.toHaveBeenCalled();
});

it('prepares a bounded set of local policy query shapes with fresh parameters', async () => {
  const { db, query } = setup('postgresql://localhost:5432/disposable');
  try {
    const ids = [randomUUID(), randomUUID()];
    for (const id of ids) {
      await db.readWorkspacePolicy({ ...scope, actorId: id }, (read) =>
        read(Prisma.sql`SELECT ${id}::uuid`),
      );
      expect(query.mock.calls.at(-2)).toEqual([
        { name: 'erp_workspace_policy_0', text: 'SELECT $1::uuid', values: [id] },
      ]);
    }
    for (let size = 1; size <= 8; ++size) {
      await db.readWorkspacePolicy(scope, (read) =>
        read(Prisma.sql`SELECT ${Prisma.join(Array.from({ length: size }, () => scope.actorId))}`),
      );
    }
    expect(query.mock.calls.at(-2)?.[0]).toBe('SELECT $1,$2,$3,$4,$5,$6,$7,$8');
  } finally {
    await db.onModuleDestroy();
  }
});
it.each(['localhost:6543/disposable', 'localhost:5432/disposable?pgbouncer=true'])(
  'keeps transaction-pooler queries unnamed for %s',
  async (path) => {
    const { db, query } = setup('postgresql://' + path);
    try {
      await db.readWorkspacePolicy(scope, (read) =>
        read(Prisma.sql`SELECT ${scope.actorId}::uuid`),
      );
      expect(query.mock.calls.at(-2)).toEqual(['SELECT $1::uuid', [scope.actorId]]);
    } finally {
      await db.onModuleDestroy();
    }
  },
);
