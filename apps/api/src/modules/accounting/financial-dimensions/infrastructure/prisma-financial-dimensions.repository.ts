import { Injectable } from '@nestjs/common';
import type {
  CreateFinancialDimensionRequest,
  FinancialDimensionDto,
  FinancialDimensionListQuery,
  OffsetPaginatedResult,
  UpdateFinancialDimensionRequest,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type { FinancialDimensionsRepositoryPort } from '../application/financial-dimensions.port';

@Injectable()
export class PrismaFinancialDimensionsRepository implements FinancialDimensionsRepositoryPort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly auditWriter: FinancialConfigAuditWriter,
  ) {}

  private toScope(ctx: ResolvedCompanyAccountingContext) {
    return {
      tenantId: ctx.tenantId,
      companyId: ctx.companyId,
      scopeLevel: 'company' as const,
      actorId: ctx.actorUserId,
    };
  }

  private mapRow(r: {
    id: string;
    tenantId: string;
    companyId: string;
    dimensionType: FinancialDimensionDto['dimensionType'];
    code: string;
    name: string;
    description: string | null;
    status: 'active' | 'inactive';
    metadata: Prisma.JsonValue;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  }): FinancialDimensionDto {
    return {
      id: r.id,
      tenantId: r.tenantId,
      companyId: r.companyId,
      dimensionType: r.dimensionType,
      code: r.code,
      name: r.name,
      description: r.description,
      status: r.status,
      metadata:
        r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
          ? r.metadata
          : {},
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async listDimensions(
    ctx: ResolvedCompanyAccountingContext,
    query: FinancialDimensionListQuery,
  ): Promise<OffsetPaginatedResult<FinancialDimensionDto>> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const where: Prisma.FinancialDimensionWhereInput = {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        ...(query.dimensionType ? { dimensionType: query.dimensionType } : {}),
        ...(query.status ? { status: query.status } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.financialDimension.count({ where }),
        tx.financialDimension.findMany({
          where,
          orderBy: [{ dimensionType: 'asc' }, { code: 'asc' }],
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
      ]);
      return {
        items: rows.map((r) => this.mapRow(r)),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async createDimension(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        const created = await tx.financialDimension.create({
          data: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            dimensionType: input.dimensionType,
            code: input.code,
            name: input.name,
            description: input.description ?? null,
            metadata: input.metadata as Prisma.InputJsonValue,
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'financial_dimension',
          entityId: created.id,
          action: 'financial_dimension.created',
          newValues: {
            dimensionType: created.dimensionType,
            code: created.code,
            name: created.name,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapRow(created);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to create financial dimension.');
    }
  }

  async updateDimension(
    ctx: ResolvedCompanyAccountingContext,
    dimensionId: string,
    input: UpdateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        const existing = await tx.financialDimension.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: dimensionId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'financial-dimension-not-found',
            code: 'FINANCIAL_DIMENSION_NOT_FOUND',
            message: 'Financial dimension not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Financial dimension was modified concurrently; refresh and retry.',
          });
        }

        const updated = await tx.financialDimension.update({
          where: { id: existing.id },
          data: {
            name: input.name ?? existing.name,
            description: input.description !== undefined ? input.description : existing.description,
            status: input.status ?? existing.status,
            metadata:
              input.metadata !== undefined
                ? (input.metadata as Prisma.InputJsonValue)
                : (existing.metadata as Prisma.InputJsonValue),
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'financial_dimension',
          entityId: updated.id,
          action: 'financial_dimension.updated',
          previousValues: {
            name: existing.name,
            status: existing.status,
            version: existing.version,
          },
          newValues: { name: updated.name, status: updated.status, version: updated.version },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapRow(updated);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to update financial dimension.');
    }
  }
}
