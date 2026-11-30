import { Injectable } from '@nestjs/common';
import { Prisma } from '@erp/database';
import {
  postingCommandSchema,
  verifyJournalEffects,
  type JournalPostingReceipt,
} from '@erp/accounting-engine';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { translatePostingFailure, type ResolvedCompanyAccountingContext } from '../../accounting';
import type {
  TicketingRepository,
  TicketMutationResult,
  TicketMasterMode,
  TicketRead,
  TicketWrite,
} from '../application/ticketing.port';

const errors: Record<string, [number, string]> = {
  TICKET_MASTER_INVALID: [422, 'Check the fields for this master entry.'],
  TICKET_MASTER_CODE_EXISTS: [409, 'This code already exists in the selected master list.'],
  TICKET_MASTER_UNAVAILABLE: [422, 'Select a route and source available to this legal company.'],
  TICKET_NOT_FOUND: [404, 'The requested ticketing record was not found.'],
  TICKET_OPERATION_MISMATCH: [409, 'The operation identifier belongs to a different request.'],
  TICKET_DUPLICATE_OCCURRENCE: [
    409,
    'An original sale already exists for this company, issuer and ticket number.',
  ],
  TICKET_REPORT_STALE: [409, 'This report changed. Return to the first page to refresh.'],
  TICKET_CREDIT_LIMIT_EXCEEDED: [422, 'This sale exceeds the configured customer credit limit.'],
  TICKET_OVERALLOCATION: [422, 'An allocation exceeds the document’s remaining balance.'],
  TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED: [
    422,
    'Allocate the full collection to eligible debt. Excess payments and advances are unavailable.',
  ],
  TICKET_DUPLICATE_ALLOCATION: [422, 'A document can appear only once in a voucher.'],
  TICKET_ALLOCATION_INELIGIBLE: [
    422,
    'Allocate only to an open document for this billed customer and company.',
  ],
  TICKET_CONTROL_REMEDIATION_REQUIRED: [
    422,
    'The original control account needs reviewed remediation before collection.',
  ],
  TICKET_BASE_CURRENCY_ONLY: [
    422,
    'Ticketing and collections support the company base currency only.',
  ],
  TICKET_DATE_INELIGIBLE: [422, 'Check the accounting, value and report dates.'],
  TICKET_POLICY_REQUIRED: [
    422,
    'The selected date requires an approved ticketing recognition and tax treatment policy.',
  ],
  TICKET_AMOUNT_INVALID: [422, 'Enter valid positive amounts within the supported precision.'],
  TICKET_TAX_EXCEEDS_COST: [
    422,
    'The supplier tax component must fit within the recorded supplier cost.',
  ],
  TICKET_SETTLEMENT_UNSUPPORTED: [422, 'This release supports supplier-credit settlement only.'],
  TICKET_PAYMENT_UNSUPPORTED: [422, 'This release records actual cash and bank collections only.'],
  TICKET_RECEIVING_ACCOUNT_INELIGIBLE: [
    422,
    'Select a configured receiving account for the payment method.',
  ],
  TICKET_SUPPLIER_INELIGIBLE: [422, 'Select an eligible supplier for this company.'],
  TICKET_CUSTOMER_INELIGIBLE: [422, 'Select an eligible billed customer for this company.'],
  TICKET_DOCUMENT_INCOMPLETE: [422, 'Complete the required ticket or voucher details.'],
  TICKET_PARTY_KIND_FIXED: [422, 'A party’s original customer or supplier type must be preserved.'],
};
function failure(error: unknown) {
  const raw = error as {
    message?: string;
    meta?: { driverAdapterError?: { cause?: { originalMessage?: string } } };
  } | null;
  const reason = raw?.meta?.driverAdapterError?.cause?.originalMessage ?? raw?.message ?? '';
  for (const [code, [statusCode, message]] of Object.entries(errors)) {
    if (reason.includes(code))
      return new DomainRuleViolationError({
        statusCode,
        message,
        code,
        slug: code.toLowerCase().replaceAll('_', '-'),
      });
  }
  return translatePostingFailure(error);
}

@Injectable()
export class PrismaTicketingRepository implements TicketingRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async master(scope: ResolvedCompanyAccountingContext, mode: TicketMasterMode, input: object) {
    try {
      return await this.db.runInTenantTransaction(
        this.scoped(scope),
        async (tx) => {
          const [row] = await tx.$queryRaw<
            { result: unknown }[]
          >(Prisma.sql`SELECT travel.ticket_master(
            ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId},
            ${mode}, ${JSON.stringify(input)}::jsonb) AS result`);
          if (!row) throw new Error('The master entry command returned no result.');
          return row.result;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      throw failure(error);
    }
  }

  async write(
    scope: ResolvedCompanyAccountingContext,
    action: TicketWrite,
    id: string | null,
    input: object,
  ) {
    try {
      return await this.db.runInTenantTransaction(
        this.scoped(scope),
        async (tx) => {
          const [row] = await tx.$queryRaw<
            {
              result: TicketMutationResult & { command?: unknown; receipt?: JournalPostingReceipt };
            }[]
          >(Prisma.sql`SELECT travel.ticketing_write(
          ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId},
          ${action}, ${id}::uuid, ${JSON.stringify(input)}::jsonb) AS result`);
          if (!row?.result) throw new Error('The ticketing command returned no result.');
          const { command, receipt, ...safe } = row.result;
          if (receipt) {
            verifyJournalEffects(postingCommandSchema.parse(command), receipt);
            await tx.$executeRaw(
              Prisma.sql`SET CONSTRAINTS accounting.check_committed_journal, travel.ticket_document_commit IMMEDIATE`,
            );
          }
          return safe;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      throw failure(error);
    }
  }

  async read(
    scope: ResolvedCompanyAccountingContext,
    view: TicketRead,
    id: string | null,
    input: object,
  ) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT travel.ticketing_read(
          ${scope.actorSubject}, ${scope.mfaLevel}, ${view}, ${id}::uuid, ${JSON.stringify(input)}::jsonb) AS result`),
        { isolationLevel: view === 'operation' ? 'ReadCommitted' : 'RepeatableRead' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  private scoped(scope: ResolvedCompanyAccountingContext) {
    return {
      tenantId: scope.tenantId,
      companyId: scope.companyId,
      actorId: scope.actorUserId,
      scopeLevel: 'company' as const,
    };
  }
}
