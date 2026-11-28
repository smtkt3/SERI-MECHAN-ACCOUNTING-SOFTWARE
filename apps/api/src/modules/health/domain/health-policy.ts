import type { DependencyCheckResult, ReadinessResponse } from '@erp/contracts';

/**
 * Pure domain readiness evaluation policy (zero NestJS, Fastify, or Prisma imports).
 * A service is 'ready' ONLY when every required dependency is strictly 'up'.
 */
export function evaluateSystemReadiness(
  checks: ReadinessResponse['checks'],
): 'ready' | 'not_ready' {
  const allChecks: readonly DependencyCheckResult[] = [
    checks.database,
    checks.redis,
    checks.supabaseAuth,
    checks.supabaseStorage,
    checks.telemetry,
  ];

  const hasUnavailableRequired = allChecks.some((check) => check.required && check.status !== 'up');

  return hasUnavailableRequired ? 'not_ready' : 'ready';
}
