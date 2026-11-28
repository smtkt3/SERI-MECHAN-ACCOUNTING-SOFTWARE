import type { DependencyCheckResult } from '@erp/contracts';
import type { Pool } from 'pg';
import { DATABASE_TIMEOUT_POLICIES } from './connection';

export interface DatabaseProbeTarget {
  readonly pool: Pool | null;
  readonly isConfigured: boolean;
  readonly timeoutMs?: number;
  readonly sanitizeErrors?: boolean;
  readonly onProbeFailure?: (error: Error) => void;
}

/**
 * Honest PostgreSQL readiness probe (ADR-022, MED-01, MED-02).
 * - Never reports 'up' unless a live `SELECT 1` succeeds within the probe timeout budget.
 * - Sanitizes external error messages when `sanitizeErrors` is true so internal hosts,
 *   ports, or infrastructure details are never leaked on public readiness routes.
 */
export async function probeDatabaseReadiness(
  target: DatabaseProbeTarget,
): Promise<DependencyCheckResult> {
  if (!target.isConfigured || !target.pool) {
    return {
      status: 'unconfigured',
      required: true,
      detail: 'DATABASE_URL is not configured; database readiness cannot be verified.',
    };
  }

  const timeoutMs = target.timeoutMs ?? DATABASE_TIMEOUT_POLICIES.readiness.queryTimeoutMs;
  const startedAt = performance.now();
  let timer: NodeJS.Timeout | undefined;

  try {
    const queryPromise = target.pool.query('SELECT 1 AS readiness_probe');
    // Prevent late unhandled rejection if timeoutPromise wins the race
    void queryPromise.catch(() => undefined);
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`PostgreSQL readiness probe timed out after ${String(timeoutMs)}ms`));
      }, timeoutMs);
      timer.unref();
    });

    await Promise.race([queryPromise, timeoutPromise]);
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return {
      status: 'up',
      required: true,
      latencyMs,
      detail: 'PostgreSQL connectivity verified.',
    };
  } catch (error) {
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    const errObj = error instanceof Error ? error : new Error('Unknown database error');
    target.onProbeFailure?.(errObj);

    const detail = target.sanitizeErrors
      ? 'PostgreSQL connectivity check failed.'
      : `PostgreSQL connectivity check failed: ${errObj.message}`;

    return {
      status: 'down',
      required: true,
      latencyMs,
      detail,
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
