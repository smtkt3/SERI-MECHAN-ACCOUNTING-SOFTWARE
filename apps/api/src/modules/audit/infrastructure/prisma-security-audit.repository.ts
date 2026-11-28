import { Injectable } from '@nestjs/common';
import type {
  OffsetPaginatedResult,
  SecurityAuditEventDto,
  SecurityAuditQuery,
} from '@erp/contracts';
import { Prisma, SecurityAuditOutcome, type SecurityEvent } from '@erp/database';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import type { SecurityAuditRepositoryPort } from '../application/security-audit-repository.port';

function mapSecurityEvent(row: SecurityEvent): SecurityAuditEventDto {
  const metadata =
    row.metadata !== null && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    tenantId: row.tenantId,
    companyId: row.companyId,
    branchId: row.branchId,
    actorUserId: row.actorUserId,
    targetType: row.targetType,
    targetId: row.targetId,
    action: row.action,
    outcome: row.outcome,
    correlationId: row.correlationId,
    reason: row.reason,
    metadata,
    occurredAt: row.occurredAt.toISOString(),
  };
}

@Injectable()
export class PrismaSecurityAuditRepository implements SecurityAuditRepositoryPort {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async listSecurityEvents(
    ctx: AuthenticatedRequestContext,
    query: SecurityAuditQuery,
  ): Promise<OffsetPaginatedResult<SecurityAuditEventDto>> {
    const scope = toDatabaseTenantScope(ctx);
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.SecurityEventWhereInput = {
      tenantId: scope.tenantId,
      ...(query.action ? { action: query.action } : {}),
      ...(query.outcome ? { outcome: SecurityAuditOutcome[query.outcome] } : {}),
    };

    return this.db.runInTenantTransaction(scope, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.securityEvent.findMany({
          where,
          orderBy: { occurredAt: 'desc' },
          skip,
          take: query.limit,
        }),
        tx.securityEvent.count({ where }),
      ]);

      return {
        items: rows.map(mapSecurityEvent),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }
}
