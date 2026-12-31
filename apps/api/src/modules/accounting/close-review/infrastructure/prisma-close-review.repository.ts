import { Injectable } from '@nestjs/common';
import {
  CloseReviewDraftSchema,
  type CloseReviewApproval,
  type CloseReviewDraft,
  type CloseReviewSnapshot,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import type { CloseReviewRepository } from '../application/close-review.port';

type PeriodCloseReview = Prisma.PeriodCloseReviewGetPayload<object>;

function failure(code: string, message: string, statusCode = 409): never {
  throw new DomainRuleViolationError({
    code,
    message,
    statusCode,
    slug: code.toLowerCase().replaceAll('_', '-'),
  });
}

function snapshot(row: PeriodCloseReview, current: boolean): CloseReviewSnapshot {
  const draft = CloseReviewDraftSchema.parse({
    expectedRevision: 0,
    periodVersion: row.periodVersion,
    ledgerVersion: row.ledgerVersion.toString(),
    checklist: row.checklist,
    evidence: row.evidence,
  });
  return {
    revision: row.revision,
    periodVersion: draft.periodVersion,
    ledgerVersion: draft.ledgerVersion,
    checklist: draft.checklist,
    evidence: draft.evidence,
    preparedBy: row.preparedBy,
    reviewedBy: row.reviewedBy,
    recordedAt: row.recordedAt.toISOString(),
    current,
  };
}

// Called in the same company transaction and, for writes, under the calendar lock shared with bank reviews.
async function currentBankEvidence(
  tx: Prisma.TransactionClient,
  scope: ResolvedCompanyAccountingContext,
  files: CloseReviewSnapshot['evidence'],
) {
  const refs = files.filter((file) => file.bankReview);
  if (!refs.length) return true;
  if (refs.some((file) => file.kind !== 'bank-review')) return false;
  const [row] = await tx.$queryRaw<{ valid: boolean }[]>(Prisma.sql`
    SELECT NOT EXISTS (
      SELECT FROM jsonb_array_elements(${JSON.stringify(refs)}::jsonb) f
      WHERE NOT EXISTS (
        SELECT FROM finance.bank_review_revisions r
        LEFT JOIN finance.bank_review_controls b
          ON (b.tenant_id,b.company_id,b.review_id)=(r.tenant_id,r.company_id,r.id)
        WHERE (r.tenant_id,r.company_id,r.id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,(f#>>'{bankReview,id}')::uuid)
          AND r.revision=(f#>>'{bankReview,revision}')::integer
          AND r.start_date=(f->>'from')::date AND r.end_date=(f->>'to')::date
          AND r.ledger_version::text=f->>'ledgerVersion'
          AND coalesce(b.evidence->>'state','legacy')=f#>>'{bankReview,state}'
          AND NOT EXISTS (SELECT FROM finance.bank_review_revisions next_review
            WHERE (next_review.tenant_id,next_review.company_id,next_review.account_id,next_review.statement_hash)
              =(r.tenant_id,r.company_id,r.account_id,r.statement_hash)
              AND next_review.revision>r.revision)
      )
    ) AS valid
  `);
  return row?.valid === true;
}

function outdatedEvidence(): never {
  failure(
    'STALE_BANK_REVIEW',
    'Replace the outdated bank review with its latest saved export before continuing.',
  );
}

@Injectable()
export class PrismaCloseReviewRepository implements CloseReviewRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  read(scope: ResolvedCompanyAccountingContext, periodId: string) {
    return this.withPeriod(scope, periodId, false, async (tx, period, ledgerVersion, latest) =>
      latest
        ? snapshot(
            latest,
            latest.ledgerVersion === ledgerVersion &&
              latest.periodVersion === period.version &&
              (await currentBankEvidence(tx, scope, snapshot(latest, true).evidence)),
          )
        : null,
    );
  }

  save(scope: ResolvedCompanyAccountingContext, periodId: string, draft: CloseReviewDraft) {
    return this.withPeriod(scope, periodId, true, async (tx, period, ledgerVersion, latest) => {
      if (
        (latest?.revision ?? 0) !== draft.expectedRevision ||
        period.version !== draft.periodVersion ||
        ledgerVersion.toString() !== draft.ledgerVersion
      ) {
        failure(
          'STALE_CLOSE_REVIEW',
          'The period, ledger or review changed. Refresh before saving.',
        );
      }
      const from = period.startDate.toISOString().slice(0, 10);
      const to = period.endDate.toISOString().slice(0, 10);
      const hashes = new Set(draft.evidence.map(({ sha256 }) => sha256));
      if (
        hashes.size !== draft.evidence.length ||
        draft.evidence.some(
          (file) =>
            file.from < from ||
            file.to > to ||
            file.from > file.to ||
            (file.kind === 'bank-review' && file.ledgerVersion !== draft.ledgerVersion),
        )
      ) {
        failure(
          'INVALID_CLOSE_EVIDENCE',
          'Use unique reconciliation references from the selected period and current ledger.',
          422,
        );
      }
      if (!(await currentBankEvidence(tx, scope, draft.evidence))) outdatedEvidence();
      const saved = await tx.periodCloseReview.create({
        data: {
          tenantId: scope.tenantId,
          companyId: scope.companyId,
          periodId,
          financialYearId: period.financialYearId,
          revision: draft.expectedRevision + 1,
          periodVersion: period.version,
          ledgerVersion,
          checklist: draft.checklist,
          evidence: draft.evidence,
          preparedBy: scope.actorUserId,
        },
      });
      return snapshot(saved, true);
    });
  }

  approve(scope: ResolvedCompanyAccountingContext, periodId: string, input: CloseReviewApproval) {
    return this.withPeriod(scope, periodId, true, async (tx, period, ledgerVersion, latest) => {
      if (latest?.ledgerVersion !== ledgerVersion || latest.periodVersion !== period.version) {
        failure(
          'STALE_CLOSE_REVIEW',
          'The period, ledger or review changed. Refresh before signing off.',
        );
      }
      const data = snapshot(latest, true);
      if (!(await currentBankEvidence(tx, scope, data.evidence))) outdatedEvidence();
      if (latest.reviewedBy === scope.actorUserId && latest.revision === input.expectedRevision + 1)
        return snapshot(latest, true);
      if (latest.revision !== input.expectedRevision)
        failure('STALE_CLOSE_REVIEW', 'The review changed. Refresh before signing off.');
      if (latest.reviewedBy)
        failure('CLOSE_ALREADY_REVIEWED', 'Finance has already signed off this revision.');
      if (latest.preparedBy === scope.actorUserId) {
        failure(
          'CLOSE_REQUIRES_INDEPENDENT_REVIEWER',
          'Ask an independent finance reviewer to sign off.',
          403,
        );
      }
      if (Object.values(data.checklist).some((value) => !value)) {
        failure(
          'CLOSE_REVIEW_INCOMPLETE',
          'Complete all checklist references before sign-off.',
          422,
        );
      }
      const saved = await tx.periodCloseReview.create({
        data: {
          tenantId: scope.tenantId,
          companyId: scope.companyId,
          periodId,
          financialYearId: period.financialYearId,
          revision: latest.revision + 1,
          periodVersion: period.version,
          ledgerVersion,
          checklist: data.checklist,
          evidence: [...data.evidence],
          preparedBy: data.preparedBy,
          reviewedBy: scope.actorUserId,
        },
      });
      return snapshot(saved, true);
    });
  }

  private async withPeriod<T>(
    scope: ResolvedCompanyAccountingContext,
    periodId: string,
    write: boolean,
    apply: (
      tx: Prisma.TransactionClient,
      period: { version: number; financialYearId: string; startDate: Date; endDate: Date },
      ledgerVersion: bigint,
      latest: PeriodCloseReview | null,
    ) => T | Promise<T>,
  ) {
    const { tenantId, companyId, actorUserId } = scope;
    return this.db.runInTenantTransaction(
      { tenantId, companyId, actorId: actorUserId, scopeLevel: 'company' },
      async (tx) => {
        if (write) {
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('accounting_calendar:' || ${tenantId}::text || ':' || ${companyId}::text,0))`,
          );
        }
        const period = await tx.accountingPeriod.findFirst({
          where: { tenantId, companyId, id: periodId, periodType: 'ordinary' },
          select: { financialYearId: true, version: true, startDate: true, endDate: true },
        });
        if (!period)
          failure('CLOSE_PERIOD_NOT_FOUND', 'Choose an ordinary period in this company.', 404);
        const ledger = await tx.companyLedgerVersion.findUnique({
          where: { tenantId_companyId: { tenantId, companyId } },
          select: { version: true },
        });
        const latest = await tx.periodCloseReview.findFirst({
          where: { tenantId, companyId, periodId },
          orderBy: { revision: 'desc' },
        });
        return apply(tx, period, ledger?.version ?? 0n, latest);
      },
    );
  }
}
