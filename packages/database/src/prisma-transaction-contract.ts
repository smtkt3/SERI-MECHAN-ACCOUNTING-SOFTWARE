import { PrismaPg } from '@prisma/adapter-pg';
import type { Pool } from 'pg';
import { Prisma, PrismaClient } from './generated/prisma/client';
import { type DatabaseTenantScope, validateTenantScope } from './tenant-context';

export { Prisma, PrismaClient };
export type { Branch, Company, Tenant } from './generated/prisma/client';
export { BranchStatus, CompanyStatus, TenantStatus } from './generated/prisma/enums';

/**
 * The 12 approved logical PostgreSQL schemas within the single authoritative
 * Supabase PostgreSQL database (Phase 02 Section 6, ADR-009).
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
 * CANONICAL ATOMICITY & SQL SAFETY RULE (Phase 02 Section 19, MED-09):
 * 1. When a business or financial use case combines Prisma ORM model operations with
 *    native SQL queries (e.g., GL aggregations, row locking `SELECT ... FOR UPDATE`,
 *    RLS `set_config`), BOTH MUST execute through the SAME Prisma interactive transaction
 *    client (`tx`) on one physical PostgreSQL connection and ACID boundary.
 * 2. Context binding strictly uses parameterised Prisma tagged SQL (`Prisma.sql` via
 *    `tx.$executeRaw`) — NEVER `$executeRawUnsafe` or string interpolation.
 * 3. PROHIBITED: Borrowing a separate `pg.PoolClient` outside an active `prisma.$transaction(...)`
 *    while claiming both operations are atomic or share `SET LOCAL` tenant RLS context.
 */
export interface PrismaSqlExecutor {
  $executeRaw(query: Prisma.Sql): Promise<number>;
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
 * Binds `SET LOCAL` tenant/company/actor variables using parameterised `Prisma.sql`
 * inside the active Prisma interactive transaction so generated Prisma models,
 * `tx.$queryRaw(Prisma.sql...)`, and `tx.$executeRaw(Prisma.sql...)` share one exact
 * PostgreSQL connection, one ACID boundary, and one fail-closed RLS scope.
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
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('app.current_tenant_id', ${scope.tenantId}, true)`,
      );
      if (scope.companyId !== undefined) {
        await tx.$executeRaw(
          Prisma.sql`SELECT set_config('app.current_company_id', ${scope.companyId}, true)`,
        );
      }
      if (scope.actorId !== undefined) {
        await tx.$executeRaw(
          Prisma.sql`SELECT set_config('app.current_actor_id', ${scope.actorId}, true)`,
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
