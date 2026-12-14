import { Injectable, Inject } from '@nestjs/common';
import { runtimeDiagnosticsSchema, type RuntimeDiagnostics } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import { RuntimeMetrics } from '../../../core/runtime-metrics';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { HealthService } from './health.service';

export const DIAGNOSTICS_STORE = Symbol('diagnostics.store');
export interface DiagnosticsStore {
  journals(ctx: AuthenticatedRequestContext): Promise<RuntimeDiagnostics['journalSample']>;
  capacity(): RuntimeDiagnostics['capacity'];
}

@Injectable()
export class DiagnosticsService {
  constructor(
    private readonly policy: AuthorizationPolicyService,
    private readonly metrics: RuntimeMetrics,
    private readonly health: HealthService,
    @Inject(DIAGNOSTICS_STORE) private readonly store: DiagnosticsStore,
  ) {}

  async read(ctx: AuthenticatedRequestContext): Promise<RuntimeDiagnostics> {
    if (ctx.scopeLevel !== 'company' || !ctx.companyId || !ctx.tenantId || ctx.branchId)
      throw new DomainRuleViolationError({
        code: 'COMPANY_SCOPE_REQUIRED',
        message: 'Choose a legal company to review diagnostics.',
        statusCode: 403,
      });
    // Match the Developer Hub gate in addition to requiring company audit access.
    for (const permission of [
      'security.audit.read',
      'travel.ticketing.read',
      'travel.ticketing.draft',
      'travel.ticketing.cost',
    ] as const) {
      this.policy.assertAuthorized(ctx, { permission, minScope: 'company' });
    }
    const canInspect = ctx.effectivePermissions.has('accounting.ledger.read');
    if (canInspect)
      this.policy.assertAuthorized(ctx, {
        permission: 'accounting.ledger.read',
        minScope: 'company',
      });
    const sample = this.metrics.snapshot(ctx);
    const readiness = await this.health.getReadiness();
    const { database, redis, telemetry } = readiness.checks;
    const journalSample =
      canInspect && database.status === 'up' ? await this.store.journals(ctx) : null;
    return runtimeDiagnosticsSchema.parse({
      ...sample,
      asOf: readiness.timestamp,
      ready: readiness.status === 'ready',
      database: database.status,
      redis: redis.status,
      telemetry: telemetry.status,
      databaseProbeMs: database.latencyMs ?? null,
      capacity: this.store.capacity(),
      journalSample,
    });
  }
}
