import { PrismaPg } from '@prisma/adapter-pg';
import type { Pool } from 'pg';
import { Prisma, PrismaClient } from './generated/prisma/client';
import { type DatabaseTenantScope, validateTenantScope } from './tenant-context';

export { Prisma, PrismaClient };

/**
 * The 12 approved logical PostgreSQL schemas within the single authoritative
 * Supabase PostgreSQL database (Phase 01B Section 4, ADR-009).
 */
export const APPROVED_POSTGRES_SCHEMAS = [
  'platform',
  'accounting',
  'travel',
  'airlines',
  'finance',
  'business',
  'assets',
  'compliance',
  'audit',
  'integration',
  'reporting',
  'config',
] as const;

export type ApprovedPostgresSchema = (typeof APPROVED_POSTGRES_SCHEMAS)[number];

/**
 * Creates a Prisma 7 `@prisma/adapter-pg` driver adapter backed by our
 * managed, TLS-verified, timeout-bounded `pg.Pool`.
 */
export function createPrismaPgAdapter(pool: Pool): PrismaPg {
  return new PrismaPg(pool);
}

/**
 * Instantiates a Prisma 7 client backed by our managed, TLS-verified, timeout-bounded `pg.Pool`
 * via `@prisma/adapter-pg` (ADR-005, ADR-013, MED-09).
 */
export function createPrismaClient(pool: Pool): PrismaClient {
  return new PrismaClient({
    adapter: createPrismaPgAdapter(pool),
  });
}

/**
 * Minimal structural contract satisfied by a Prisma 7 interactive transaction client (`tx`)
 * inside `prisma.$transaction(async (tx) => ...)`.
 *
 * CANONICAL PHASE 02+ ATOMICITY RULE (MED-09):
 * When a financial use case combines Prisma ORM operations (e.g. master data / entities)
 * with parameterised native SQL (e.g. GL ledger queries, row locking `SELECT ... FOR UPDATE`,
 * `set_config` RLS variables), BOTH MUST execute through the SAME Prisma interactive
 * transaction client (`tx.$executeRaw` / `tx.$queryRaw`).
 *
 * PROHIBITED: Borrowing a separate `pg.PoolClient` outside `prisma.$transaction(...)`
 * while claiming both operations are atomic or share `SET LOCAL` tenant RLS context.
 */
export interface PrismaSqlExecutor {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

export interface PrismaTransactionCapableClient<TTx extends PrismaSqlExecutor> {
  $transaction<TResult>(
    fn: (tx: TTx) => Promise<TResult>,
    options?: {
      readonly maxWait?: number;
      readonly timeout?: number;
      readonly isolationLevel?:
        'ReadUncommitted' | 'ReadCommitted' | 'RepeatableRead' | 'Serializable';
    },
  ): Promise<TResult>;
}

export interface UnifiedPrismaTransactionOptions {
  readonly maxWaitMs?: number;
  readonly timeoutMs?: number;
  readonly isolationLevel?: 'ReadUncommitted' | 'ReadCommitted' | 'RepeatableRead' | 'Serializable';
}

/**
 * Canonical Phase 02+ unified Prisma + Native SQL tenant transaction helper.
 * Binds `SET LOCAL` tenant/company/actor variables inside the active Prisma interactive
 * transaction so Prisma models, `tx.$queryRaw`, and `tx.$executeRaw` share one exact
 * PostgreSQL connection, one ACID boundary, and one RLS scope.
 */
export async function executeUnifiedPrismaTenantTransaction<TTx extends PrismaSqlExecutor, TResult>(
  prismaClient: PrismaTransactionCapableClient<TTx>,
  scope: DatabaseTenantScope,
  callback: (tx: TTx) => Promise<TResult>,
  options?: UnifiedPrismaTransactionOptions,
): Promise<TResult> {
  validateTenantScope(scope);

  return prismaClient.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        `SELECT set_config('app.current_tenant_id', $1, true)`,
        scope.tenantId,
      );
      if (scope.companyId !== undefined) {
        await tx.$executeRawUnsafe(
          `SELECT set_config('app.current_company_id', $1, true)`,
          scope.companyId,
        );
      }
      if (scope.actorId !== undefined) {
        await tx.$executeRawUnsafe(
          `SELECT set_config('app.current_actor_id', $1, true)`,
          scope.actorId,
        );
      }
      return callback(tx);
    },
    {
      maxWait: options?.maxWaitMs ?? 5_000,
      timeout: options?.timeoutMs ?? 15_000,
      ...(options?.isolationLevel ? { isolationLevel: options.isolationLevel } : {}),
    },
  );
}
