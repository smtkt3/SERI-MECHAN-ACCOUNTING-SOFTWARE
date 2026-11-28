import type { Pool, PoolClient } from 'pg';

export interface DatabaseTenantScope {
  readonly tenantId: string;
  readonly companyId?: string;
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

export function validateTenantScope(scope: DatabaseTenantScope): void {
  assertValidScopeUuid(scope.tenantId, 'tenantId');
  if (scope.companyId !== undefined) {
    assertValidScopeUuid(scope.companyId, 'companyId');
  }
  if (scope.actorId !== undefined) {
    assertValidScopeUuid(scope.actorId, 'actorId');
  }
}

/**
 * Executes a PostgreSQL transaction with transaction-scoped tenant context
 * (`set_config(..., true)` == `SET LOCAL`) inside the exact same DB connection
 * and transaction boundary (ADR-009, ADR-013, HIGH-03).
 *
 * Hardened failure semantics:
 * 1. Validates scope UUIDs before borrowing a pool connection.
 * 2. Destroys unusable connections (`client.release(true)`) if BEGIN, ROLLBACK, or COMMIT fails,
 *    preventing aborted/poisoned sockets or leaked context from returning to pg.Pool.
 * 3. Preserves the original business/database exception even if ROLLBACK also fails.
 * 4. Wraps COMMIT failures in `UncertainTransactionCommitError` so callers reconcile idempotently.
 * 5. Guarantees `client.release(...)` executes exactly once.
 */
export async function withTenantTransaction<TResult>(
  pool: Pool,
  scope: DatabaseTenantScope,
  callback: (client: PoolClient) => Promise<TResult>,
  options?: TenantTransactionOptions,
): Promise<TResult> {
  validateTenantScope(scope);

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
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [scope.tenantId]);
      if (scope.companyId !== undefined) {
        await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [
          scope.companyId,
        ]);
      }
      if (scope.actorId !== undefined) {
        await client.query(`SELECT set_config('app.current_actor_id', $1, true)`, [scope.actorId]);
      }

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
