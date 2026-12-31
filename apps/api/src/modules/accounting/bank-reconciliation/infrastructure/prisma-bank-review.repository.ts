import { Injectable } from '@nestjs/common';
import {
  BankMatchSchema,
  BankReviewEvidenceSchema,
  type SaveBankReview,
  type BankReviewRevision,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import type { BankReviewRepository } from '../application/bank-review.service';

function problem(code: string, message: string, statusCode = 409): never {
  throw new DomainRuleViolationError({
    code,
    message,
    statusCode,
    slug: code.toLowerCase().replaceAll('_', '-'),
  });
}

function date(value: Date) {
  return value.toISOString().slice(0, 10);
}

function branchConflict(): never {
  problem(
    'BANK_REVIEW_BRANCH_MISMATCH',
    'Reopen the statement in its original branch view and refresh before saving.',
  );
}

function snapshot(row: Prisma.BankReviewRevisionGetPayload<object>): BankReviewRevision {
  return {
    id: row.id,
    revision: row.revision,
    from: date(row.startDate),
    to: date(row.endDate),
    currency: row.currency,
    ledgerVersion: row.ledgerVersion.toString(),
    matches: BankMatchSchema.array().parse(row.matches),
    preparedBy: row.preparedBy,
    recordedAt: row.recordedAt.toISOString(),
  };
}

@Injectable()
export class PrismaBankReviewRepository implements BankReviewRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  read(scope: ResolvedCompanyAccountingContext, accountId: string, statementHash: string) {
    const { tenantId, companyId, actorUserId } = scope;
    return this.db.runInTenantTransaction(
      { tenantId, companyId, scopeLevel: 'company', actorId: actorUserId },
      async (tx) => {
        const review = await tx.bankReviewRevision.findFirst({
          where: { tenantId, companyId, accountId, statementHash },
          orderBy: { revision: 'desc' },
        });
        if (!review) return null;
        const [control] = await tx.$queryRaw<{ evidence: unknown }[]>(Prisma.sql`
          SELECT evidence FROM finance.bank_review_controls
          WHERE (tenant_id,company_id,review_id)=(${tenantId}::uuid,${companyId}::uuid,${review.id}::uuid)`);
        return control
          ? { ...snapshot(review), control: BankReviewEvidenceSchema.parse(control.evidence) }
          : snapshot(review);
      },
    );
  }

  save(scope: ResolvedCompanyAccountingContext, accountId: string, review: SaveBankReview) {
    const { tenantId, companyId, actorUserId } = scope;
    return this.db.runInTenantTransaction(
      { tenantId, companyId, scopeLevel: 'company', actorId: actorUserId },
      async (tx) => {
        const lock = 'accounting_calendar:' + tenantId + ':' + companyId;
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`);
        const coa = 'accounting_coa:' + tenantId + ':' + companyId;
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${coa},0))`,
        );
        const owner = { tenantId, companyId, accountId };
        const account = await tx.account.findFirst({
          where: {
            tenantId,
            companyId,
            id: accountId,
            accountSubtype: 'bank_account',
            isPostingAccount: true,
            isControlAccount: false,
          },
          select: { currencyCode: true, company: { select: { baseCurrency: true } } },
        });
        if (!account)
          problem('BANK_ACCOUNT_REQUIRED', 'Choose an eligible company bank account.', 404);
        if ((account.currencyCode ?? account.company.baseCurrency) !== review.currency)
          problem(
            'BANK_REVIEW_CURRENCY_MISMATCH',
            'Use the currency configured for this bank account.',
            422,
          );
        const version = await tx.companyLedgerVersion.findUnique({
          where: { tenantId_companyId: { tenantId, companyId } },
          select: { version: true },
        });
        const ledgerVersion = version?.version ?? 0n;
        if (ledgerVersion.toString() !== review.ledgerVersion)
          problem(
            'BANK_REVIEW_LEDGER_CHANGED',
            'The bank ledger changed. Find matches again before saving.',
          );
        const latest = await tx.bankReviewRevision.findFirst({
          where: { ...owner, statementHash: review.statementHash },
          orderBy: { revision: 'desc' },
          select: { id: true, revision: true },
        });
        if (latest) {
          const [origin] = await tx.$queryRaw<{ same: boolean }[]>(Prisma.sql`
            SELECT finance.bank_review_in_view(${latest.id}::uuid) AS same`);
          if (!origin?.same) branchConflict();
        }
        if ((latest?.revision ?? 0) !== review.expectedRevision)
          problem(
            'BANK_REVIEW_CHANGED',
            'Another user saved this review. Reload its confirmations.',
          );
        const lineIds = review.matches.flatMap((match) => match.lineIds);
        if (lineIds.length) await this.checkMatches(tx, owner, review, lineIds);
        const recorded = await tx.bankReviewRevision
          .create({
            data: {
              ...owner,
              statementHash: review.statementHash,
              startDate: new Date(review.from),
              endDate: new Date(review.to),
              currency: review.currency,
              ledgerVersion,
              revision: review.expectedRevision + 1,
              matches: review.matches,
              preparedBy: actorUserId,
            },
          })
          .catch((error: unknown) => {
            // A conflicting statement revision may be invisible under branch RLS.
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
              branchConflict();
            throw error;
          });
        if (!review.control) return snapshot(recorded);
        const [control] = await tx.$queryRaw<{ evidence: unknown }[]>(Prisma.sql`
          INSERT INTO finance.bank_review_controls(tenant_id,company_id,review_id,evidence)
          VALUES (${tenantId}::uuid,${companyId}::uuid,${recorded.id}::uuid,${JSON.stringify(review.control)}::jsonb)
          RETURNING evidence`);
        return {
          ...snapshot(recorded),
          control: BankReviewEvidenceSchema.parse(control?.evidence),
        };
      },
    );
  }

  private async checkMatches(
    tx: Prisma.TransactionClient,
    { tenantId, companyId, accountId }: { tenantId: string; companyId: string; accountId: string },
    review: SaveBankReview,
    lineIds: string[],
  ) {
    const incoming = review.matches.map(({ rowHash }) => rowHash);
    const [conflict] = await tx.$queryRaw<{ present: boolean }[]>(Prisma.sql`
      WITH active_reviews AS (
        SELECT DISTINCT ON (statement_hash) matches
        FROM finance.bank_review_revisions
        WHERE tenant_id=${tenantId}::uuid AND company_id=${companyId}::uuid AND account_id=${accountId}::uuid
          AND statement_hash<>${review.statementHash}
        ORDER BY statement_hash, revision DESC
      )
      SELECT EXISTS (
        SELECT 1 FROM active_reviews, jsonb_array_elements(matches) AS match
        WHERE match->>'rowHash' IN (${Prisma.join(incoming)})
          OR (match->'lineIds') ?| ARRAY[${Prisma.join(lineIds)}]::text[]
      ) AS present`);
    if (conflict?.present)
      problem(
        'BANK_REVIEW_DUPLICATE_MATCH',
        'A row or ledger line already belongs to another saved review.',
      );

    const lines = await tx.$queryRaw<{ id: string; amount: string }[]>(Prisma.sql`
      SELECT l.id, (CASE WHEN l.direction='debit' THEN l.transaction_amount ELSE -l.transaction_amount END)::text AS amount
      FROM accounting.journal_lines l
      JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
      WHERE l.tenant_id=${tenantId}::uuid AND l.company_id=${companyId}::uuid AND l.account_id=${accountId}::uuid
        AND l.id IN (${Prisma.join(lineIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND l.transaction_currency=${review.currency} AND j.accounting_date BETWEEN ${review.from}::date AND ${review.to}::date`);
    const amountByLine = new Map(lines.map(({ id, amount }) => [id, amount]));
    for (const match of review.matches) {
      let total = parseFinancialDecimal('0');
      for (const id of match.lineIds) {
        const amount = amountByLine.get(id);
        if (amount === undefined)
          problem(
            'BANK_REVIEW_ENTRY_UNAVAILABLE',
            'Each ledger line must be unique and belong to the selected bank account, currency and period.',
            422,
          );
        amountByLine.delete(id);
        total = total.plus(amount);
      }
      if (!total.eq(match.amount))
        problem(
          'BANK_REVIEW_AMOUNT_MISMATCH',
          'The posted movements and statement amount must agree exactly.',
          422,
        );
    }
  }
}
