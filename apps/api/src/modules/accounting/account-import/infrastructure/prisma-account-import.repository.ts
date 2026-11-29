import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ImportAccountsCsvRequest } from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type {
  AccountImportConfirmResultDto,
  AccountImportRepositoryPort,
} from '../application/account-import.port';
import {
  buildFormulaSafeAccountsCsv,
  validateCoaImportCsv,
  type CoaCsvValidationReport,
  type ExistingCompanyAccountSummary,
} from '../domain/coa-csv-validator';

@Injectable()
export class PrismaAccountImportRepository implements AccountImportRepositoryPort {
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

  async validateImportDryRun(
    ctx: ResolvedCompanyAccountingContext,
    input: ImportAccountsCsvRequest,
  ): Promise<CoaCsvValidationReport> {
    // Strictly read-only dry-run: ZERO database writes!
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const [existing, currencies] = await Promise.all([
        tx.account.findMany({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
          select: {
            id: true,
            code: true,
            classification: true,
            isPostingAccount: true,
            hierarchyDepth: true,
          },
        }),
        tx.currency.findMany({ where: { status: 'active' }, select: { code: true } }),
      ]);

      const existingMap = new Map<string, ExistingCompanyAccountSummary>(
        existing.map((a) => [a.code, a]),
      );
      const validCurrencies = new Set(currencies.map((c) => c.code.trim()));

      const validationDigest = createHash('sha256').update(input.csvContent, 'utf8').digest('hex');
      const report = validateCoaImportCsv({
        csvContent: input.csvContent,
        existingAccounts: existingMap,
        validCurrencies,
      });
      return {
        ...report,
        validationDigest,
      };
    });
  }

  async confirmImportAtomic(
    ctx: ResolvedCompanyAccountingContext,
    input: ImportAccountsCsvRequest,
  ): Promise<AccountImportConfirmResultDto> {
    const contentDigest = createHash('sha256').update(input.csvContent, 'utf8').digest('hex');
    if (input.expectedValidationDigest && input.expectedValidationDigest !== contentDigest) {
      throw new DomainRuleViolationError({
        statusCode: 409,
        slug: 'import-payload-digest-mismatch',
        code: 'IMPORT_PAYLOAD_DIGEST_MISMATCH',
        message:
          'Confirmed CSV content does not match the dry-run validated SHA-256 digest. Re-run validation before confirming.',
      });
    }

    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        // Acquire company COA advisory lock BEFORE re-validating so concurrent imports/edits serialize cleanly
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`accounting_coa:${ctx.tenantId}:${ctx.companyId}`}, 0))`,
        );

        const [existing, currencies] = await Promise.all([
          tx.account.findMany({
            where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
            select: {
              id: true,
              code: true,
              classification: true,
              isPostingAccount: true,
              hierarchyDepth: true,
            },
          }),
          tx.currency.findMany({ where: { status: 'active' }, select: { code: true } }),
        ]);

        const existingMap = new Map<string, ExistingCompanyAccountSummary>(
          existing.map((a) => [a.code, a]),
        );
        const validCurrencies = new Set(currencies.map((c) => c.code.trim()));

        const report = validateCoaImportCsv({
          csvContent: input.csvContent,
          existingAccounts: existingMap,
          validCurrencies,
        });

        if (!report.valid) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'coa-import-validation-failed',
            code: 'COA_IMPORT_VALIDATION_FAILED',
            message: `CSV import failed validation with ${String(report.errors.length)} error(s): ${report.errors
              .slice(0, 3)
              .map((e) => `row ${String(e.rowNumber)} [${e.errorCode}] ${e.message}`)
              .join('; ')}`,
          });
        }

        const codeToId = new Map<string, string>(existing.map((a) => [a.code, a.id]));
        const importedCodes: string[] = [];

        for (const row of report.normalizedRows) {
          const parentAccountId = row.parentCode ? (codeToId.get(row.parentCode) ?? null) : null;
          const created = await tx.account.create({
            data: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              code: row.code,
              name: row.name,
              description: row.description,
              classification: row.classification,
              reportingSubcategory: row.reportingSubcategory,
              parentAccountId,
              normalBalance: row.normalBalance,
              isContra: row.isContra,
              isPostingAccount: row.isPostingAccount,
              isControlAccount: row.isControlAccount,
              currencyCode: row.currencyCode,
              externalAccountRef: row.externalAccountRef,
              reportingGroupCode: row.reportingGroupCode,
              status: row.status,
            },
            select: { id: true, code: true },
          });
          codeToId.set(created.code, created.id);
          importedCodes.push(created.code);
        }

        const batchId = randomUUID();
        const auditEventId = await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'account_import',
          entityId: batchId,
          action: 'accounts.csv_imported',
          newValues: {
            importedCount: importedCodes.length,
            sampleCodes: importedCodes.slice(0, 10),
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return {
          importedCount: importedCodes.length,
          importedCodes,
          auditEventId,
        };
      });
    } catch (err) {
      rethrowAccountingDbError(
        err,
        'Atomic Chart of Accounts CSV import failed and was rolled back.',
      );
    }
  }

  async exportAccountsCsv(ctx: ResolvedCompanyAccountingContext): Promise<string> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const rows = await tx.account.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        orderBy: [{ code: 'asc' }],
      });
      const idToCode = new Map(rows.map((r) => [r.id, r.code]));

      return buildFormulaSafeAccountsCsv(
        rows.map((r) => ({
          code: r.code,
          name: r.name,
          classification: r.classification,
          reportingSubcategory: r.reportingSubcategory,
          parentCode: r.parentAccountId ? (idToCode.get(r.parentAccountId) ?? null) : null,
          normalBalance: r.normalBalance,
          isContra: r.isContra,
          isPostingAccount: r.isPostingAccount,
          isControlAccount: r.isControlAccount,
          status: r.status,
          currencyCode: r.currencyCode ? r.currencyCode.trim() : null,
          externalAccountRef: r.externalAccountRef,
          reportingGroupCode: r.reportingGroupCode,
          description: r.description,
        })),
      );
    });
  }
}
