import { Injectable } from '@nestjs/common';
import type {
  CreateDocumentNumberingPolicyRequest,
  DocumentNumberingPolicyDto,
  PreviewDocumentNumberQuery,
  UpdateDocumentNumberingPolicyRequest,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import {
  formatDocumentNumberPreview,
  toIsoDateString,
} from '../../shared/domain/accounting-policies';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type {
  DocumentNumberingRepositoryPort,
  DocumentNumberPreviewResultDto,
} from '../application/document-numbering.port';

@Injectable()
export class PrismaDocumentNumberingRepository implements DocumentNumberingRepositoryPort {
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

  private mapPolicy(p: {
    id: string;
    tenantId: string;
    companyId: string;
    branchId: string | null;
    documentType: DocumentNumberingPolicyDto['documentType'];
    prefix: string;
    separator: string;
    sequenceLength: number;
    startingValue: number;
    includeFinancialYear: boolean;
    includeBranchCode: boolean;
    resetFrequency: DocumentNumberingPolicyDto['resetFrequency'];
    effectiveFrom: Date;
    status: DocumentNumberingPolicyDto['status'];
    version: number;
    createdAt: Date;
    updatedAt: Date;
    branch?: { code: string } | null;
  }): DocumentNumberingPolicyDto {
    return {
      id: p.id,
      tenantId: p.tenantId,
      companyId: p.companyId,
      branchId: p.branchId,
      documentType: p.documentType,
      prefix: p.prefix,
      separator: p.separator,
      sequenceLength: p.sequenceLength,
      startingValue: p.startingValue,
      includeFinancialYear: p.includeFinancialYear,
      includeBranchCode: p.includeBranchCode,
      resetFrequency: p.resetFrequency,
      effectiveFrom: toIsoDateString(p.effectiveFrom),
      status: p.status,
      version: p.version,
      samplePreview: formatDocumentNumberPreview({
        prefix: p.prefix,
        separator: p.separator,
        sequenceLength: p.sequenceLength,
        startingValue: p.startingValue,
        includeFinancialYear: p.includeFinancialYear,
        includeBranchCode: p.includeBranchCode,
        branchCode: p.branch?.code ?? (p.includeBranchCode ? 'BR' : undefined),
        financialYearLabel: String(p.effectiveFrom.getUTCFullYear()),
      }),
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  async listPolicies(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly DocumentNumberingPolicyDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const rows = await tx.documentNumberingPolicy.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        include: { branch: { select: { code: true } } },
        orderBy: [{ documentType: 'asc' }, { effectiveFrom: 'desc' }],
      });
      return rows.map((r) => this.mapPolicy(r));
    });
  }

  async createPolicy(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        if (input.branchId) {
          const branch = await tx.branch.findFirst({
            where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: input.branchId },
            select: { id: true },
          });
          if (!branch) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'invalid-branch-reference',
              code: 'BRANCH_NOT_IN_COMPANY',
              message: 'Specified branchId does not belong to this legal company.',
            });
          }
        }

        const created = await tx.documentNumberingPolicy.create({
          data: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            branchId: input.branchId ?? null,
            documentType: input.documentType,
            prefix: input.prefix,
            separator: input.separator,
            sequenceLength: input.sequenceLength,
            startingValue: input.startingValue,
            includeFinancialYear: input.includeFinancialYear,
            includeBranchCode: input.includeBranchCode,
            resetFrequency: input.resetFrequency,
            effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00Z`),
            status: input.status,
          },
          include: { branch: { select: { code: true } } },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'document_numbering_policy',
          entityId: created.id,
          action: 'document_numbering.created',
          newValues: {
            documentType: created.documentType,
            prefix: created.prefix,
            sequenceLength: created.sequenceLength,
            startingValue: created.startingValue,
            resetFrequency: created.resetFrequency,
            effectiveFrom: input.effectiveFrom,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapPolicy(created);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to create document numbering policy.');
    }
  }

  async updatePolicy(
    ctx: ResolvedCompanyAccountingContext,
    policyId: string,
    input: UpdateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        const existing = await tx.documentNumberingPolicy.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: policyId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'numbering-policy-not-found',
            code: 'DOCUMENT_NUMBERING_POLICY_NOT_FOUND',
            message: 'Document numbering policy not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Document numbering policy was modified concurrently; refresh and retry.',
          });
        }

        const updated = await tx.documentNumberingPolicy.update({
          where: { id: existing.id },
          data: {
            prefix: input.prefix ?? existing.prefix,
            separator: input.separator ?? existing.separator,
            sequenceLength: input.sequenceLength ?? existing.sequenceLength,
            startingValue: input.startingValue ?? existing.startingValue,
            includeFinancialYear: input.includeFinancialYear ?? existing.includeFinancialYear,
            includeBranchCode: input.includeBranchCode ?? existing.includeBranchCode,
            resetFrequency: input.resetFrequency ?? existing.resetFrequency,
            effectiveFrom: input.effectiveFrom
              ? new Date(`${input.effectiveFrom}T00:00:00Z`)
              : existing.effectiveFrom,
            status: input.status ?? existing.status,
            version: { increment: 1 },
          },
          include: { branch: { select: { code: true } } },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'document_numbering_policy',
          entityId: updated.id,
          action: 'document_numbering.updated',
          previousValues: {
            prefix: existing.prefix,
            sequenceLength: existing.sequenceLength,
            startingValue: existing.startingValue,
            status: existing.status,
            version: existing.version,
          },
          newValues: {
            prefix: updated.prefix,
            sequenceLength: updated.sequenceLength,
            startingValue: updated.startingValue,
            status: updated.status,
            version: updated.version,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapPolicy(updated);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to update document numbering policy.');
    }
  }

  async previewPolicy(
    ctx: ResolvedCompanyAccountingContext,
    policyId: string,
    query: PreviewDocumentNumberQuery,
  ): Promise<DocumentNumberPreviewResultDto> {
    // Strictly read-only preview: NEVER mutates database state or consumes any sequence number!
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const policy = await tx.documentNumberingPolicy.findFirst({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: policyId },
        include: { branch: { select: { code: true } } },
      });
      if (!policy) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'numbering-policy-not-found',
          code: 'DOCUMENT_NUMBERING_POLICY_NOT_FOUND',
          message: 'Document numbering policy not found within this legal company.',
        });
      }

      const previewNumber = formatDocumentNumberPreview({
        prefix: policy.prefix,
        separator: policy.separator,
        sequenceLength: policy.sequenceLength,
        startingValue: policy.startingValue,
        includeFinancialYear: policy.includeFinancialYear,
        includeBranchCode: policy.includeBranchCode,
        financialYearLabel: query.financialYearLabel,
        branchCode: query.branchCode ?? policy.branch?.code,
        sampleSequenceOffset: query.sampleSequenceOffset,
      });

      return {
        policyId: policy.id,
        documentType: policy.documentType,
        previewNumber,
        sequenceConsumed: false,
        policyVersion: policy.version,
      };
    });
  }
}
