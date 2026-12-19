import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@erp/database';
import type {
  CashCustomerQuery,
  IurFeed,
  TicketPartyInput,
  TicketCompareDates,
  TicketCompareQuery,
  TicketIssuanceQuery,
  TicketSaleRegisterQuery,
  WalkInSaleCreate,
} from '@erp/contracts';
import {
  postingCommandSchema,
  verifyJournalEffects,
  type JournalPostingReceipt,
} from '@erp/accounting-engine';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { ApiConfigService } from '../../../config/api-config.service';
import { PartyProfileCipher } from './party-profile-cipher';
import { translatePostingFailure, type ResolvedCompanyAccountingContext } from '../../accounting';
import type {
  SabreConnectionRef,
  SabreEnsBinding,
  SabreEnsOperation,
  SabreOperation,
} from '../application/sabre.port';
import type {
  CommercialVoucherMode,
  TicketingRepository,
  TicketCompareMode,
  TicketMutationResult,
  TicketMasterMode,
  TicketRead,
  TicketRefundAction,
  TicketWrite,
} from '../application/ticketing.port';

const errors: Record<string, [number, string]> = {
  TICKET_BANK_REFERENCE: [422, 'Enter the bank transaction reference.'],
  TICKET_MAPPING_DATE_FIXED: [
    409,
    'The original effective date is fixed for this receiving account.',
  ],
  TICKET_PLAN_STALE: [409, 'Reopen the sale and review its current balance and linked voucher.'],
  COMMERCIAL_VOUCHER_INVALID: [422, 'Check the voucher dates, amounts, discount and advance.'],
  COMMERCIAL_VOUCHER_LOOKUP: [422, 'Choose master entries and posting accounts from this company.'],
  COMMERCIAL_VOUCHER_CHANGED: [409, 'Open the latest revision before saving.'],
  REFUND_PRICING_INVALID: [
    422,
    'Check ticket entitlement, penalty, agency fee and remaining supplier credit.',
  ],
  REFUND_AMOUNT_CHANGED: [
    409,
    'The receipt balance or the approved figures changed. Refresh and review the refund.',
  ],
  REFUND_POLICY_REQUIRED: [
    422,
    'Finance must approve an effective refund posting policy and account mappings for this company.',
  ],
  REFUND_EVIDENCE_REQUIRED: [
    422,
    'Confirm the airline credit, posting date and payout evidence before submitting.',
  ],
  REFUND_REVIEW_REQUIRED: [
    409,
    'Check the current revision, reviewer and approval expiry before continuing.',
  ],
  TICKET_REFUND_INVALID: [
    422,
    'Check the selected tickets, refund dates and accounts for each amount.',
  ],
  TICKET_REFUND_ACCOUNT: [422, 'Choose an eligible account for the refund date and company.'],
  TICKET_REFUND_DUPLICATE: [
    409,
    'At least one selected ticket already belongs to an active refund draft.',
  ],
  TICKET_REFUND_CHANGED: [409, 'This refund changed. Open the latest draft before saving.'],
  IUR_REVIEW_REQUIRED: [
    422,
    'Confirm the original issue and check the full ticket number, carrier and passenger against the IUR.',
  ],
  SABRE_SCOPE_DENIED: [403, 'The Sabre connection or PCC is outside the authorised company scope.'],
  SABRE_REVIEW_REQUIRED: [
    422,
    'This observation needs review before it can be used in accounting.',
  ],
  SABRE_TICKET_CLAIMED: [
    409,
    'A Sabre ticket is already linked to a sale. Open Sabre Imports to review the match.',
  ],
  SABRE_DUPLICATE_CANDIDATE: [
    409,
    'An existing sale contains one or more of these tickets. Review the matching sale first.',
  ],
  TICKET_COMPARE_FILTER_INVALID: [422, 'Check the ticket comparison filters.'],
  TICKET_COMPARE_TOO_MANY_ROWS: [
    422,
    'Select a shorter date range or one source to compare up to 5,000 tickets.',
  ],
  TICKET_COMPARE_TOO_MANY_SOURCES: [422, 'Select a shorter date range to load source choices.'],
  TICKET_SOURCE_SUPPLIER_LOCKED: [
    409,
    'This source already has an approved supplier. Update the posting policy before changing the link.',
  ],
  TICKET_PAYABLE_MISSING: [
    422,
    'Configure an active trade payable control account for this company.',
  ],
  TICKET_MASTER_INVALID: [422, 'Check the fields for this master entry.'],
  MASTER_ENTRY_CHANGED: [409, 'This record changed. Reopen the latest version before saving.'],
  TICKET_MASTER_CODE_EXISTS: [409, 'This code already exists in the selected master list.'],
  TICKET_MASTER_UNAVAILABLE: [422, 'Select a route and source available to this legal company.'],
  TICKET_NOT_FOUND: [404, 'The requested ticketing record was not found.'],
  TICKET_OPERATION_MISMATCH: [409, 'The operation identifier belongs to a different request.'],
  TICKET_DUPLICATE_OCCURRENCE: [
    409,
    'An original sale already exists for this company, issuer and ticket number.',
  ],
  TICKET_ISSUANCE_DATE_INVALID: [422, 'Choose a valid ticket issue date.'],
  TICKET_REPORT_STALE: [409, 'This report changed. Return to the first page to refresh.'],
  TICKET_CREDIT_LIMIT_EXCEEDED: [422, 'This sale exceeds the configured customer credit limit.'],
  TICKET_CORRECTION_INVALID: [
    422,
    'Choose a posted supplier payment and enter a valid reason, evidence reference and explicit positive allocations.',
  ],
  TICKET_CORRECTION_LIMIT: [
    422,
    'The requested correction exceeds the remaining amount on the original payment allocation or the full remaining selection has changed.',
  ],
  TICKET_OVERALLOCATION: [422, 'An allocation exceeds the document’s remaining balance.'],
  TICKET_RECEIPT_MUST_BE_FULLY_ALLOCATED: [
    422,
    'Allocate the exact transaction amount to eligible open items. Excess payments and advances are unavailable.',
  ],
  TICKET_DUPLICATE_ALLOCATION: [422, 'A document can appear only once in a voucher.'],
  TICKET_ALLOCATION_INELIGIBLE: [
    422,
    'Choose a posted item belonging to the selected party and company, recognized on or before the accounting date.',
  ],
  TICKET_CONTROL_REMEDIATION_REQUIRED: [
    422,
    'The historical control account no longer matches the eligible mapping. Review the account before settlement.',
  ],
  REFUND_RULE_STALE: [409, 'The refund proposal was revised. Reload it before saving.'],
  TICKET_BRANCH_REQUIRED: [422, 'Select the issuing branch before submitting the sale.'],
  TICKET_BRANCH_INELIGIBLE: [422, 'Select an active branch of this company.'],
  TICKET_SEPARATE_BRANCH_ALLOCATIONS: [422, 'Use a separate voucher for each issuing branch.'],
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
  TICKET_SUPPLIER_PAYMENT_INVALID: [
    422,
    'Provide one funding account and payment reference. Only positive base-currency allocations against the selected supplier are supported.',
  ],
  TICKET_DIRECT_POLICY_INACTIVE: [
    422,
    'Direct posting requires a current, independently approved ticket sale policy for this date.',
  ],
  TICKET_DIRECT_BRANCH_NOT_ENABLED: [
    422,
    'Direct posting has not been enabled for the selected issuing branch.',
  ],
  TICKET_DIRECT_SOURCE_NOT_CONFIGURED: [
    422,
    'Finance must link this ticket source to an active supplier before you can post the receipt.',
  ],
  TICKET_DIRECT_ROLE_NOT_ENABLED: [
    403,
    'Your assigned role does not allow direct ticket sale posting.',
  ],
  TICKET_SETTLEMENT_UNSUPPORTED: [422, 'This release supports supplier-credit settlement only.'],
  TICKET_PAYMENT_UNSUPPORTED: [422, 'This release records actual cash and bank collections only.'],
  TICKET_COLLECTION_NOT_ENABLED: [
    422,
    'Nothing was posted. Ask Finance to enable payment posting for the current ticket sale policy, then submit this receipt again.',
  ],
  TICKET_RECEIVING_ACCOUNT_INELIGIBLE: [
    422,
    'Select an eligible cash or bank account for this payment method.',
  ],
  RECEIPT_EDIT_CONFLICT: [
    409,
    'This receipt or its payments changed. Refresh the receipt and review the latest version.',
  ],
  RECEIPT_EDIT_UNAVAILABLE: [
    409,
    'This receipt cannot be corrected here. Check its source, operator and linked transactions.',
  ],
  RECEIPT_EDIT_LOCKED: [
    409,
    'Keep the customer, branch, source, ticket count and original accounting date unchanged.',
  ],
  RECEIPT_EDIT_PAYMENT: [
    422,
    'Check the linked receipt voucher, receiving account and payment amount.',
  ],
  RECEIPT_EDIT_FINANCIAL: [
    409,
    'A financial correction requires an active correction policy and an open period.',
  ],
  RECEIPT_EDIT_EMPTY: [422, 'Change at least one receipt detail before saving.'],
  TICKET_SUPPLIER_INELIGIBLE: [422, 'Select an eligible supplier for this company.'],
  TICKET_CUSTOMER_INELIGIBLE: [422, 'Select an eligible billed customer for this company.'],
  TICKET_DOCUMENT_INCOMPLETE: [422, 'Complete the required ticket or voucher details.'],
  TICKET_PARTY_KIND_FIXED: [422, 'A party’s original customer or supplier type must be preserved.'],
};
function isCatalogTimeout(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'P2024' || code === 'P2028';
}

function failure(error: unknown) {
  if (error instanceof DomainRuleViolationError) return error;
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
  private readonly logger = new Logger(PrismaTicketingRepository.name);
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly config: ApiConfigService,
  ) {}

  async refund(
    scope: ResolvedCompanyAccountingContext,
    action: TicketRefundAction,
    id: string | null,
    input: object,
  ) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          action === 'rule' || action === 'save-rule'
            ? tx.$queryRaw<{ result: unknown }[]>(
                Prisma.sql`SELECT travel.ticket_refund_rule_draft(${scope.actorSubject},${scope.mfaLevel},${action},${JSON.stringify(input)}::jsonb) AS result`,
              )
            : tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT travel.ticket_refund(
          ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId}, ${action}, ${id}::uuid, ${JSON.stringify(input)}::jsonb
        ) AS result`),
        { isolationLevel: 'ReadCommitted' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async iur(
    scope: ResolvedCompanyAccountingContext,
    feed: IurFeed,
    operation: 'receive' | 'list' | 'detail' | 'draft',
    input: object,
  ) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(
            Prisma.sql`SELECT travel.sabre_iur(${scope.actorSubject},${scope.mfaLevel},${scope.correlationId},${operation},${JSON.stringify(feed)}::jsonb,${JSON.stringify(input)}::jsonb) AS result`,
          ),
        { isolationLevel: 'ReadCommitted' },
      );
      return row?.result;
    } catch (error) {
      throw failure(error);
    }
  }

  async sabreEns(
    scope: ResolvedCompanyAccountingContext,
    connection: SabreConnectionRef,
    binding: SabreEnsBinding,
    action: SabreEnsOperation,
    input: object,
  ) {
    const pin = this.sabrePin(connection);
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT travel.sabre_ens(
          ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId}, ${action},
          ${JSON.stringify({ ...pin, subscriptionId: binding.subscriptionId, assignedSubject: binding.actor, partyCodes: binding.aliases })}::jsonb,
          ${JSON.stringify(input)}::jsonb) AS result`),
        { isolationLevel: 'ReadCommitted' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async sabre(
    scope: ResolvedCompanyAccountingContext,
    connection: SabreConnectionRef,
    action: SabreOperation,
    input: object,
  ) {
    const pin = this.sabrePin(connection);
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT travel.sabre_import(
          ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId}, ${action},
          ${JSON.stringify(pin)}::jsonb, ${JSON.stringify(input)}::jsonb) AS result`),
        {
          isolationLevel: ['create', 'link', 'stage'].includes(action)
            ? 'ReadCommitted'
            : 'RepeatableRead',
        },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async salesRegister(scope: ResolvedCompanyAccountingContext, query: TicketSaleRegisterQuery) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT travel.sale_receipt_register(
          ${scope.actorSubject}, ${JSON.stringify(query)}::jsonb) AS result`),
        { isolationLevel: 'RepeatableRead' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async findCashCustomers(scope: ResolvedCompanyAccountingContext, text: string, byPhone: boolean) {
    try {
      const [row] = await this.db.runInTenantTransaction(this.scoped(scope), (tx) =>
        tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`
          SELECT travel.cash_customer_matches(${scope.actorSubject}, ${text}, ${byPhone ? 'phone' : 'directory'}) AS result
        `),
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async cashCustomerProfile(
    scope: ResolvedCompanyAccountingContext,
    customerId: string,
    cursor?: string,
  ) {
    try {
      const [row] = await this.db.runInTenantTransaction(this.scoped(scope), (tx) =>
        tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`
          SELECT travel.cash_customer_profile(${scope.actorSubject}, ${customerId}::uuid, ${cursor ?? null}::uuid) AS result
        `),
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async cashCustomers(scope: ResolvedCompanyAccountingContext, query: CashCustomerQuery) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`
          SELECT travel.cash_customer_report(${scope.actorSubject}, ${JSON.stringify(query)}::jsonb) AS result
        `),
        { isolationLevel: 'RepeatableRead' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async reportDefaults(scope: ResolvedCompanyAccountingContext) {
    try {
      const [row] = await this.db.runInTenantTransaction(this.scoped(scope), (tx) =>
        tx.$queryRaw<{ result: unknown }[]>(
          Prisma.sql`SELECT travel.ticket_report_defaults(${scope.actorSubject}) AS result`,
        ),
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async compare(
    scope: ResolvedCompanyAccountingContext,
    mode: TicketCompareMode,
    query: TicketCompareQuery,
  ) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT travel.ticket_compare(
          ${scope.actorSubject}, ${mode}, ${query.from}::date, ${query.to}::date, ${query.source ?? null}
          ) AS result`),
        { isolationLevel: 'RepeatableRead' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async compareRefunds(scope: ResolvedCompanyAccountingContext, dates: TicketCompareDates) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT travel.ticket_refund_compare(
          ${scope.actorSubject}, ${dates.from}::date, ${dates.to}::date
        ) AS result`),
        { isolationLevel: 'RepeatableRead' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async commercialVoucher(
    scope: ResolvedCompanyAccountingContext,
    mode: CommercialVoucherMode,
    input: object,
  ) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`
          SELECT travel.commercial_voucher(${scope.actorSubject},${scope.correlationId},
            ${mode},${JSON.stringify(input)}::jsonb) AS result`),
        { isolationLevel: 'ReadCommitted' },
      );
      return row?.result ?? null;
    } catch (error) {
      throw failure(error);
    }
  }

  async master(scope: ResolvedCompanyAccountingContext, mode: TicketMasterMode, input: object) {
    const catalogRead = mode === 'list' || mode === 'receipt-options';
    const master = (operation: TicketMasterMode, values: object) => Prisma.sql`travel.ticket_master(
      ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId},
      ${operation}, ${JSON.stringify(values)}::jsonb)`;
    const query =
      mode === 'receipt-options'
        ? Prisma.sql`SELECT jsonb_build_object(
          'sources', ${master('list', { kind: 'source' })},
          'routes', ${master('list', { kind: 'route' })},
          'carriers', ${master('list', { kind: 'carrier' })},
          'sectors', ${master('list', { kind: 'sector' })}
        ) AS result`
        : Prisma.sql`SELECT ${master(mode, input)} AS result`;
    const run = (retry = false) =>
      this.db.runInTenantTransaction(
        this.scoped(scope),
        async (tx) => {
          const [row] = await tx.$queryRaw<{ result: unknown }[]>(query);
          if (!row) throw new Error('The master entry command returned no result.');
          return row.result;
        },
        { isolationLevel: 'ReadCommitted', ...(retry && { maxWaitMs: 2_000, timeoutMs: 8_000 }) },
      );

    const started = performance.now();
    try {
      return await run();
    } catch (error) {
      if (!catalogRead || !isCatalogTimeout(error)) throw failure(error);
      // Retry a short acquisition failure once while still inside the request budget.
      if (performance.now() - started < 6_500) {
        try {
          return await run(true);
        } catch (retryError) {
          if (!isCatalogTimeout(retryError)) throw failure(retryError);
        }
      }
      throw new DomainRuleViolationError({
        statusCode: 503,
        code: 'TICKET_CATALOG_BUSY',
        message: 'The receipt options are temporarily busy. Try loading them again.',
      });
    }
  }

  async write(
    scope: ResolvedCompanyAccountingContext,
    action: TicketWrite,
    id: string | null,
    input: object,
    masterEntry = false,
  ) {
    try {
      return await this.db.runInTenantTransaction(
        this.scoped(scope),
        async (tx) => {
          if (masterEntry)
            await tx.$queryRaw(Prisma.sql`SELECT set_config('app.master_entry_party','on',true)`);
          return this.writeTicketCommand(tx, scope, action, id, input);
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      throw failure(error);
    }
  }

  async createWalkInSale(scope: ResolvedCompanyAccountingContext, input: WalkInSaleCreate) {
    const { operationId, draft, collectionPlan } = input;
    const passenger = draft.lines[0];
    if (!passenger) throw new Error('A validated walk-in sale requires a passenger.');

    // The customer and receipt have separate audit operations. Both keys stay stable on retry.
    const hash = createHash('sha256')
      .update('walk-in-customer:' + scope.actorUserId + ':' + operationId)
      .digest('hex');
    const partyOperation = [
      hash.slice(0, 8),
      hash.slice(8, 12),
      '8' + hash.slice(13, 16),
      'a' + hash.slice(17, 20),
      hash.slice(20, 32),
    ].join('-');
    try {
      return await this.db.runInTenantTransaction(
        this.scoped(scope),
        async (tx) => {
          const partyCode = 'WALKIN-' + hash.slice(0, 32).toUpperCase();
          if (draft.customerPhone) {
            const [check] = await tx.$queryRaw<{ matched: boolean }[]>(Prisma.sql`
              SELECT jsonb_array_length(travel.cash_customer_matches(
                ${scope.actorSubject}, ${draft.customerPhone}, 'create', ${partyCode}
              )->'items') > 0 AS matched
            `);
            if (check?.matched) {
              throw new DomainRuleViolationError({
                statusCode: 409,
                slug: 'walk-in-phone-match',
                code: 'TICKET_WALK_IN_PHONE_MATCH',
                message:
                  'This number already belongs to a cash customer. Select the billed customer before submitting.',
              });
            }
          }
          await tx.$queryRaw(Prisma.sql`SELECT set_config('app.master_entry_party','on',true)`);
          const party = await this.writeTicketCommand(tx, scope, 'party-create', null, {
            operationId: partyOperation,
            kind: 'direct',
            code: partyCode,
            name: passenger.passenger,
            ...(draft.customerPhone && { phone: draft.customerPhone }),
            termsDays: 0,
            creditLimit: null,
          });
          await tx.$queryRaw(Prisma.sql`SELECT set_config('app.master_entry_party','off',true)`);
          return this.writeTicketCommand(tx, scope, 'create', null, {
            operationId,
            draft: { ...draft, customerId: party.id },
            collectionPlan,
            ...('recordReceipt' in input && { recordReceipt: input.recordReceipt }),
          });
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      throw failure(error);
    }
  }

  private async writeTicketCommand(
    tx: Prisma.TransactionClient,
    scope: ResolvedCompanyAccountingContext,
    action: TicketWrite,
    id: string | null,
    input: object,
  ) {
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
  }

  async writeParty(
    scope: ResolvedCompanyAccountingContext,
    id: string | null,
    input: TicketPartyInput,
    masterEntry: boolean,
  ) {
    const { profile, expectedProfileVersion, ...party } = input;
    if (!profile)
      return this.write(scope, id ? 'party-edit' : 'party-create', id, party, masterEntry);
    const cipher = new PartyProfileCipher(this.config.raw.MASTER_ENTRY_PROFILE_KEY);
    try {
      return await this.db.runInTenantTransaction(
        this.scoped(scope),
        async (tx) => {
          if (masterEntry)
            await tx.$queryRaw(Prisma.sql`SELECT set_config('app.master_entry_party','on',true)`);
          const payload = {
            ...party,
            expectedProfileVersion,
            profileDigest: cipher.fingerprint(profile),
          };
          const [row] = await tx.$queryRaw<{ result: TicketMutationResult }[]>(Prisma.sql`
          SELECT travel.ticketing_write(${scope.actorSubject},${scope.mfaLevel},${scope.correlationId},
            ${id ? 'party-edit' : 'party-create'},${id}::uuid,${JSON.stringify(payload)}::jsonb) AS result
        `);
          if (!row) throw new Error('The party command returned no result.');
          const saved = row.result.id;
          if (profile.sectorId) {
            const [option] = await tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`
            SELECT travel.ticket_master(${scope.actorSubject},${scope.mfaLevel},${scope.correlationId},
              'sector-check',${JSON.stringify({ id: profile.sectorId })}::jsonb) AS result
          `);
            if (option?.result !== true)
              throw new DomainRuleViolationError({
                statusCode: 422,
                code: 'TICKET_MASTER_UNAVAILABLE',
                slug: 'ticket-master-unavailable',
                message: 'Select a sector available to the company.',
              });
          }
          const envelope = cipher.seal(profile, this.profileBinding(scope, saved));
          await tx.$queryRaw(Prisma.sql`SELECT travel.party_profile(${scope.actorSubject},${scope.mfaLevel},
          ${saved}::uuid,${party.operationId}::uuid,${expectedProfileVersion ?? 0}::integer,${envelope})`);
          return row.result;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      throw failure(error);
    }
  }

  async readPartyProfile(
    scope: ResolvedCompanyAccountingContext,
    id: string,
    masterEntry: boolean,
  ) {
    try {
      const [row] = await this.db.runInTenantTransaction(this.scoped(scope), async (tx) => {
        if (masterEntry)
          await tx.$queryRaw(Prisma.sql`SELECT set_config('app.master_entry_party','on',true)`);
        return tx.$queryRaw<{ result: { version: number; sealed: string | null } }[]>(Prisma.sql`
          SELECT travel.party_profile(${scope.actorSubject},${scope.mfaLevel},${id}::uuid,NULL,NULL,NULL) AS result
        `);
      });
      if (!row) throw new Error('The party profile could not be read.');
      const { version, sealed } = row.result;
      return {
        version,
        profile: sealed
          ? new PartyProfileCipher(this.config.raw.MASTER_ENTRY_PROFILE_KEY).open(
              sealed,
              this.profileBinding(scope, id),
            )
          : {},
      };
    } catch (error) {
      throw failure(error);
    }
  }

  private profileBinding(scope: ResolvedCompanyAccountingContext, id: string) {
    return JSON.stringify(['party-profile', scope.tenantId, scope.companyId, id.toLowerCase()]);
  }

  async ticketIssuance(scope: ResolvedCompanyAccountingContext, query: TicketIssuanceQuery) {
    try {
      const [row] = await this.db.runInTenantTransaction(
        this.scoped(scope),
        (tx) =>
          tx.$queryRaw<{ result: unknown }[]>`SELECT travel.ticket_issuance_summary(
          ${scope.actorSubject}, ${query.date}::date, ${query.branch ?? null}::text
        ) AS result`,
      );
      return row?.result ?? null;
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
        async (tx) => {
          if (['dashboard', 'receivables', 'payables', 'statement'].includes(view)) {
            // The historical control catalogue can underestimate large legacy journal populations.
            // Prefer set joins for this aggregate and avoid compiling its small lookup subqueries.
            await tx.$executeRaw`SELECT set_config('enable_nestloop','off',true), set_config('jit','off',true)`;
          }
          const ticketRead = Prisma.sql`travel.ticketing_read(
            ${scope.actorSubject}, ${scope.mfaLevel}, ${view}, ${id}::uuid, ${JSON.stringify(input)}::jsonb)`;
          if (view === 'document') {
            return tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`
              WITH authorized_document AS MATERIALIZED (SELECT ${ticketRead} AS result)
              SELECT jsonb_set(document.result, '{history}', history.events, false) AS result
              FROM authorized_document document
              CROSS JOIN LATERAL (
                SELECT coalesce(jsonb_agg(
                  entry.event || jsonb_build_object('actorName', nullif(btrim(actor.display_name), ''))
                  ORDER BY entry.position
                ), '[]'::jsonb) AS events
                FROM jsonb_array_elements(document.result->'history') WITH ORDINALITY AS entry(event, position)
                LEFT JOIN platform.users actor ON actor.id=(entry.event->>'actorId')::uuid
              ) history
            `);
          }
          return tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`SELECT ${ticketRead} AS result`);
        },
        { isolationLevel: view === 'operation' ? 'ReadCommitted' : 'RepeatableRead' },
      );
      return row?.result ?? null;
    } catch (error) {
      const problem = failure(error);
      if (
        problem instanceof DomainRuleViolationError &&
        problem.code === 'POSTING_TRANSACTION_ABORTED'
      ) {
        this.logger.warn(
          {
            event: 'ticket.read.interrupted',
            operation: view,
            status: 503,
            code: 'TICKET_READ_INTERRUPTED',
            correlationId: scope.correlationId,
          },
          'Ticket read interrupted',
        );
        throw new DomainRuleViolationError({
          statusCode: 503,
          code: 'TICKET_READ_INTERRUPTED',
          slug: 'ticket-read-interrupted',
          message: 'The requested data could not be read. Refresh the view to try again.',
        });
      }
      throw problem;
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

  private sabrePin(connection: SabreConnectionRef) {
    return {
      connectionId: connection.id,
      branchId: connection.branchId,
      environment: connection.environment,
      pcc: connection.pcc,
      credentialVersion: connection.credentialVersion,
      matchDkToPartyCode: connection.matchDkToPartyCode,
    };
  }
}
