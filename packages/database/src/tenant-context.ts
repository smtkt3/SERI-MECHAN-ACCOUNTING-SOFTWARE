import type { Pool, PoolClient } from 'pg';
import { Prisma } from './generated/prisma/client';

export type DatabaseScopeLevel = 'tenant' | 'company' | 'branch';

export interface DatabaseTenantScope {
  readonly tenantId: string;
  /**
   * Explicit database RLS scope level (Phase 03 Section 13):
   * - `'tenant'`: explicitly authorised tenant-wide access across all companies in `tenantId`.
   * - `'company'`: strictly restricted to `companyId` (requires `companyId`).
   * - `'branch'`: strictly restricted to `(companyId, branchId)` (requires both).
   *
   * SECURITY INVARIANT: Omitting `companyId` WITHOUT setting `scopeLevel: 'tenant'`
   * NEVER silently widens access to every company — PostgreSQL RLS fails closed!
   */
  readonly scopeLevel?: DatabaseScopeLevel;
  readonly companyId?: string;
  readonly branchId?: string;
  readonly actorId?: string;
}

export interface TenantTransactionOptions {
  readonly onRollbackError?: (rollbackError: unknown, originalError: unknown) => void;
}

/**
 * Thrown when PostgreSQL `COMMIT` fails or disconnects mid-commit.
 * Because the commit outcome on the server is uncertain (it may have committed before
 * the socket dropped), callers MUST NOT blindly auto-retry financial postings without
 * reconciling via unique idempotency keys and authoritative database state (HIGH-03).
 */
export class UncertainTransactionCommitError extends Error {
  readonly commitUncertain = true;
  override readonly cause: unknown;

  constructor(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(
      `Database COMMIT failed with uncertain outcome (${message}). Reconcile via idempotency key before retrying.`,
    );
    this.name = 'UncertainTransactionCommitError';
    this.cause = cause;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertValidScopeUuid(value: string, fieldName: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`Invalid UUID provided for ${fieldName}.`);
  }
}

/**
 * Validates and resolves the effective PostgreSQL RLS scope level without ever
 * silently widening an absent `companyId` to tenant-wide scope.
 */
export function resolveEffectiveDatabaseScopeLevel(
  scope: DatabaseTenantScope,
): DatabaseScopeLevel | undefined {
  assertValidScopeUuid(scope.tenantId, 'tenantId');
  if (scope.companyId !== undefined) {
    assertValidScopeUuid(scope.companyId, 'companyId');
  }
  if (scope.branchId !== undefined) {
    assertValidScopeUuid(scope.branchId, 'branchId');
  }
  if (scope.actorId !== undefined) {
    assertValidScopeUuid(scope.actorId, 'actorId');
  }

  if (scope.branchId !== undefined && scope.companyId === undefined) {
    throw new Error('companyId is required whenever branchId is specified.');
  }

  if (scope.scopeLevel === 'company' && scope.companyId === undefined) {
    throw new Error('companyId is required when scopeLevel is "company".');
  }

  if (
    scope.scopeLevel === 'branch' &&
    (scope.companyId === undefined || scope.branchId === undefined)
  ) {
    throw new Error('Both companyId and branchId are required when scopeLevel is "branch".');
  }

  if (scope.scopeLevel === 'tenant' && scope.branchId !== undefined) {
    throw new Error('branchId cannot be combined with scopeLevel "tenant".');
  }

  if (scope.scopeLevel !== undefined) {
    return scope.scopeLevel;
  }

  if (scope.branchId !== undefined) {
    return 'branch';
  }
  if (scope.companyId !== undefined) {
    return 'company';
  }

  // Intentionally returns undefined when neither companyId nor explicit scopeLevel='tenant'
  // is supplied, causing company/branch-scoped PostgreSQL RLS policies to fail closed.
  return undefined;
}

/** One parameterised SET LOCAL projection for native and Prisma callers. */
export function tenantScopeSettings(scope: DatabaseTenantScope): Prisma.Sql {
  const effectiveScopeLevel = resolveEffectiveDatabaseScopeLevel(scope);
  // Bind the complete verified scope in one round trip before any business
  // query. set_config(..., true) stays local to this interactive transaction.
  const settings = [Prisma.sql`set_config('app.current_tenant_id', ${scope.tenantId}, true)`];
  if (effectiveScopeLevel !== undefined)
    settings.push(Prisma.sql`set_config('app.current_scope_level', ${effectiveScopeLevel}, true)`);
  if (scope.companyId !== undefined)
    settings.push(Prisma.sql`set_config('app.current_company_id', ${scope.companyId}, true)`);
  if (scope.branchId !== undefined)
    settings.push(Prisma.sql`set_config('app.current_branch_id', ${scope.branchId}, true)`);
  if (scope.actorId !== undefined)
    settings.push(Prisma.sql`set_config('app.current_actor_id', ${scope.actorId}, true)`);
  return Prisma.sql`SELECT ${Prisma.join(settings)}`;
}

export function validateTenantScope(scope: DatabaseTenantScope): void {
  resolveEffectiveDatabaseScopeLevel(scope);
}

/**
 * Executes a PostgreSQL transaction with transaction-scoped tenant/company/branch context
 * (`set_config(..., true)` == `SET LOCAL`) inside the exact same DB connection
 * and transaction boundary (ADR-009, ADR-013, HIGH-03, Phase 03 Section 13).
 */
export async function withTenantTransaction<TResult>(
  pool: Pool,
  scope: DatabaseTenantScope,
  callback: (client: PoolClient) => Promise<TResult>,
  options?: TenantTransactionOptions,
): Promise<TResult> {
  const settings = tenantScopeSettings(scope);

  const client = await pool.connect();
  let destroyClient = false;

  try {
    try {
      await client.query('BEGIN');
    } catch (beginError) {
      destroyClient = true;
      throw beginError;
    }

    let result: TResult;
    try {
      await client.query(settings.text, [...settings.values]);
      result = await callback(client);
    } catch (businessOrQueryError) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        destroyClient = true;
        options?.onRollbackError?.(rollbackError, businessOrQueryError);
      }
      throw businessOrQueryError;
    }

    try {
      await client.query('COMMIT');
      return result;
    } catch (commitError) {
      destroyClient = true;
      throw new UncertainTransactionCommitError(commitError);
    }
  } finally {
    client.release(destroyClient);
  }
}
