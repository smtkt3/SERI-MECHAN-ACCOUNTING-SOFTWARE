import { Injectable } from '@nestjs/common';
import {
  type JournalPostingReceipt,
  PostingIntegrityError,
  PostingOutcomeUnknownError,
  type PostingCommand,
  verifyJournalEffects,
} from '@erp/accounting-engine';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import type { JournalPostingRepository } from '../application/journal-posting.port';

const failures = {
  PAYMENT_APPROVAL_NOT_FOUND: 404,
  PAYMENT_APPROVER_INELIGIBLE: 403,
  PAYMENT_FINAL_APPROVAL_REQUIRED: 403,
  PAYMENT_APPROVAL_RULE_CHANGED: 409,
  PAYMENT_APPROVAL_CHANGED: 409,
  PAYMENT_APPROVAL_RULE_INVALID: 422,
  PAYMENT_APPROVAL_EFFECT_MISSING: 422,
  VOUCHER_POLICY_UNAVAILABLE: 422,
  BANK_VOUCHER_ALREADY_POSTED: 409,
  BANK_VOUCHER_DETAILS_MISMATCH: 422,
  BANK_VOUCHER_ROW_UNAVAILABLE: 409,
  BANK_VOUCHER_INVALID: 422,
  BANK_VOUCHER_LINK_CHANGED: 409,
  VOUCHER_MAPPING_REQUIRED: 422,
  SERVICE_FIELDS_INVALID: 422,
  SERVICE_CREDIT_REQUIRED: 422,
  SERVICE_CHANGED: 409,
  SERVICE_PENDING: 409,
  SERVICE_DUPLICATE: 409,
  SERVICE_LIMIT: 422,
  SERVICE_NOT_FOUND: 404,
  VOUCHER_POSTING_ABSENT: 404,
  COMMERCIAL_VOUCHER_POSTED: 409,
  COMMERCIAL_VOUCHER_INVALID: 422,
  COMMERCIAL_VOUCHER_LOOKUP: 422,
  TICKET_OPERATION_MISMATCH: 409,
  TICKET_SOURCE_REVERSAL_REQUIRED: 422,
  POSTING_SCOPE_REQUIRED: 403,
  POSTING_PERMISSION_REQUIRED: 403,
  MFA_ASSURANCE_REQUIRED: 403,
  INSUFFICIENT_SCOPE: 403,
  INSUFFICIENT_PERMISSIONS: 403,
  JOURNAL_SELF_APPROVAL: 403,
  WORKFLOW_APPROVAL_INELIGIBLE: 409,
  JOURNAL_EXECUTOR_INELIGIBLE: 403,
  WORKFLOW_VERSION_CONFLICT: 409,
  WORKFLOW_TRANSITION_INVALID: 409,
  WORKFLOW_IDEMPOTENCY_MISMATCH: 409,
  WORKFLOW_POSTING_UNRESOLVED: 409,
  JOURNAL_REVIEW_STALE: 409,
  JOURNAL_WORKFLOW_NOT_FOUND: 404,
  INVALID_WORKFLOW_DRAFT: 422,
  WORKFLOW_REASON_REQUIRED: 422,
  INCOMPLETE_JOURNAL_DRAFT: 422,
  JOURNAL_BACKDATE_REASON_REQUIRED: 422,
  JOURNAL_BACKDATE_PERMISSION_REQUIRED: 403,
  POSTING_APPROVAL_REQUIRED: 403,
  POSTING_APPROVAL_EFFECT_MISMATCH: 409,
  JOURNAL_EVIDENCE_MISMATCH: 422,
  INVALID_POSTING_COMMAND: 422,
  IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: 409,
  DUPLICATE_FINANCIAL_EVENT: 409,
  POSTING_PROFILE_NOT_APPROVED: 422,
  POSTING_POLICY_NOT_FOUND: 422,
  POSTING_YEAR_NOT_OPEN: 422,
  POSTING_PERIOD_NOT_OPEN: 422,
  MISSING_CONTROL_MAPPING: 422,
  MISSING_POSTING_MAPPING: 422,
  CONTRA_ACCOUNT_INELIGIBLE: 422,
  PAYMENT_VOUCHER_ACCOUNT_INELIGIBLE: 422,
  RECEIVE_VOUCHER_ACCOUNT_INELIGIBLE: 422,
  INVALID_RECEIVE_VOUCHER: 422,
  INVALID_PAYMENT_VOUCHER: 422,
  ACCOUNT_INELIGIBLE: 422,
  INVALID_CONTRA_VOUCHER: 422,
  CONTRA_VOUCHER_KIND_IMMUTABLE: 422,
  CONTROL_ACCOUNT_ORIGIN_REQUIRED: 422,
  INVALID_JOURNAL_DIMENSION: 422,
  JOURNAL_CURRENCY_DISABLED: 422,
  INVALID_TRANSACTION_CURRENCY_PRECISION: 422,
  INVALID_BASE_CURRENCY_AMOUNT: 422,
  EXCHANGE_RATE_NOT_FOUND: 422,
  INELIGIBLE_JOURNAL_REVERSAL: 422,
  JOURNAL_ALREADY_REVERSED: 409,
  REVERSAL_ACCOUNT_REMEDIATION_REQUIRED: 422,
  JOURNAL_UNBALANCED: 422,
  JOURNAL_INCOMPLETE: 422,
  NUMBERING_BRANCH_REQUIRED: 422,
  JOURNAL_NUMBER_POLICY_NOT_FOUND: 422,
  JOURNAL_SEQUENCE_EXHAUSTED: 409,
} as const;

function postgresFailure(error: unknown) {
  const errors = error as {
    message?: string;
    code?: string;
    meta?: { driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } } };
  } | null;
  const original = errors?.meta?.driverAdapterError?.cause;
  return {
    code: original?.originalCode ?? errors?.code,
    message: original?.originalMessage ?? errors?.message ?? '',
  };
}

const abortedStates = ['55P03', '40P01', '40001', '57014', 'P2034'];
const rejectedStates = ['23503', '23505', '23514', '42501', 'P2002', 'P2003'];

export function translatePostingFailure(error: unknown): Error {
  const { code: sqlState, message } = postgresFailure(error);
  for (const [code, status] of Object.entries(failures)) {
    if (message.includes(code)) {
      return new DomainRuleViolationError({
        statusCode: status,
        slug: code.toLowerCase().replaceAll('_', '-'),
        code,
        message: 'The posting command was rejected by an accounting control.',
      });
    }
  }
  if (sqlState && abortedStates.includes(sqlState)) {
    return new DomainRuleViolationError({
      statusCode: 409,
      slug: 'posting-transaction-aborted',
      code: 'POSTING_TRANSACTION_ABORTED',
      message:
        'The posting transaction did not commit. Revalidate before repeating the same command.',
    });
  }
  if (error instanceof PostingIntegrityError) return error;
  return new Error('The journal persistence operation failed.');
}

@Injectable()
export class PrismaJournalPostingRepository implements JournalPostingRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async post(
    scope: ResolvedCompanyAccountingContext,
    command: PostingCommand,
  ): Promise<JournalPostingReceipt> {
    const state = { awaitingCommit: false };
    try {
      return await this.db.runInTenantTransaction(
        this.databaseScope(scope),
        async (tx) => {
          if (command.sourceModule === 'manual_journal') {
            await tx.$queryRaw(
              Prisma.sql`SELECT set_config('app.verified_aal', ${scope.mfaLevel}, true)`,
            );
          }
          const rows = await tx.$queryRaw<
            { receipt: JournalPostingReceipt }[]
          >(Prisma.sql`SELECT accounting.post_journal(
            ${scope.actorSubject}, ${scope.correlationId}, ${JSON.stringify(command)}::jsonb
          ) AS receipt`);
          const receipt = rows[0]?.receipt;
          if (!receipt) throw new PostingIntegrityError();
          verifyJournalEffects(command, receipt);
          await tx.$executeRaw(
            Prisma.sql`SET CONSTRAINTS accounting.check_committed_journal IMMEDIATE`,
          );
          state.awaitingCommit = true;
          return receipt;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      const { code } = postgresFailure(error);
      if (
        !state.awaitingCommit ||
        (code && (abortedStates.includes(code) || rejectedStates.includes(code)))
      ) {
        throw translatePostingFailure(error);
      }
      // Never repeat a write after a connection or commit error. The read waits
      // on the same company gate before consulting authoritative journal state.
      const receipt = await this.reconcile(scope, command).catch(() => null);
      if (receipt) return receipt;
      throw new PostingOutcomeUnknownError();
    }
  }

  async reconcile(
    scope: ResolvedCompanyAccountingContext,
    command: PostingCommand,
  ): Promise<JournalPostingReceipt | null> {
    try {
      return await this.db.runInTenantTransaction(
        this.databaseScope(scope),
        async (tx) => {
          if (command.sourceModule === 'manual_journal') {
            await tx.$queryRaw(
              Prisma.sql`SELECT set_config('app.verified_aal', ${scope.mfaLevel}, true)`,
            );
          }
          const rows = await tx.$queryRaw<
            { receipt: JournalPostingReceipt | null }[]
          >(Prisma.sql`SELECT accounting.reconcile_journal(
            ${scope.actorSubject}, ${JSON.stringify(command)}::jsonb
          ) AS receipt`);
          const receipt = rows[0]?.receipt ?? null;
          if (receipt) verifyJournalEffects(command, receipt);
          return receipt;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      throw translatePostingFailure(error);
    }
  }

  private databaseScope(scope: ResolvedCompanyAccountingContext) {
    return {
      tenantId: scope.tenantId,
      companyId: scope.companyId,
      actorId: scope.actorUserId,
      scopeLevel: 'company' as const,
    };
  }
}
