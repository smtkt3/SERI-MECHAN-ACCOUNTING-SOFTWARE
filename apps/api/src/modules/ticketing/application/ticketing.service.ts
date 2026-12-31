import {
  receiptLossReportSchema,
  receiptUserPolicySchema,
  commissionReportSchema,
  receiptPricingSchema,
} from '@erp/contracts';
import {
  type ReceiptControlInput,
  type CreditInstruction,
  creditRegisterSchema,
  receiptControlResultSchema,
  receiptControlReportSchema,
} from '@erp/contracts';
import { Inject, Injectable } from '@nestjs/common';
import {
  commercialRecordSchema,
  commercialRegisterSchema,
  ticketCompareDatabaseSchema,
  ticketCompareSourcesSchema,
  ticketRefundCompareDatabaseSchema,
  ticketRefundOptionsSchema,
  refundRuleDraftSchema,
  ticketRefundPageSchema,
  ticketRefundRecordSchema,
  ticketRefundSourceSchema,
  ticketRefundSourcesSchema,
  ticketSaleRegisterSchema,
  ticketReceiptOptionsSchema,
  ticketDirectoryCode,
  ticketMasterCreateSchema,
  routineEntrySchema,
  ticketIssuanceSummarySchema,
  cashCustomerReportSchema,
  cashCustomerMatchesSchema,
  cashCustomerProfileSchema,
  ticketReportDefaultsSchema,
  type CashCustomerQuery,
  type TicketCompareDates,
  type TicketCompareQuery,
  type TicketDraft,
  type TicketIssuanceQuery,
  type TicketPartyInput,
  type TicketReportQuery,
  type TicketSaleRegisterQuery,
  type WalkInSaleCreate,
} from '@erp/contracts';
import type { PermissionCode } from '@erp/permissions';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../accounting';
import {
  TICKET_REPOSITORY,
  type CommercialVoucherMode,
  type TicketCompareMode,
  type TicketMasterMode,
  type TicketRead,
  type TicketRefundAction,
  type TicketWrite,
  type TicketingRepository,
} from './ticketing.port';

const cursorPayload = z.strictObject({
  binding: z.string(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  key: z.tuple([z.string().regex(/^(?:[0-9-]{10}|[0-9]{1,60}(?:\.[0-9]{1,4})?)$/), z.uuid()]),
});
const pageShape = z
  .object({ version: z.string(), next: cursorPayload.shape.key.nullable() })
  .loose();
const financialDay = z.iso.date();
const unsigned = z.string().regex(/^[0-9]{1,60}(?:\.[0-9]{1,4})?$/);

function invalidCursor(): never {
  throw new DomainRuleViolationError({
    statusCode: 400,
    slug: 'invalid-ticket-report-cursor',
    code: 'TICKET_CURSOR_INVALID',
    message: 'The continuation does not belong to this company, report and date range.',
  });
}

@Injectable()
export class TicketingService {
  constructor(@Inject(TICKET_REPOSITORY) private readonly repo: TicketingRepository) {}

  async commercialVoucher(
    ctx: AuthenticatedRequestContext,
    mode: CommercialVoucherMode,
    input: object,
  ) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.cost');
    if (mode === 'save') requireJournalCompany(ctx, 'travel.ticketing.draft');
    const value = await this.repo.commercialVoucher(scope, mode, input);
    if (mode === 'list') return commercialRegisterSchema.parse(value);
    if (!value) {
      throw new DomainRuleViolationError({
        code: 'TICKET_NOT_FOUND',
        statusCode: 404,
        message: 'The voucher is unavailable in this company.',
      });
    }
    return commercialRecordSchema.parse(value);
  }
  async financeRefundRule(ctx: AuthenticatedRequestContext) {
    requireJournalCompany(ctx, 'accounting.configuration.read');
    const permission = ctx.effectivePermissions.has('accounting.posting_config.manage')
      ? 'accounting.posting_config.manage'
      : ctx.effectivePermissions.has('accounting.refund_policy.approve')
        ? 'accounting.refund_policy.approve'
        : 'accounting.configuration.approve';
    const scope = requireJournalCompany(ctx, permission);
    return refundRuleDraftSchema.parse(await this.repo.refund(scope, 'rule', null, {}));
  }

  async refund(
    ctx: AuthenticatedRequestContext,
    action: TicketRefundAction,
    id: string | null,
    input: object = {},
  ) {
    if (action === 'save-rule') {
      const scope = requireJournalCompany(ctx, 'accounting.posting_config.manage', true);
      if (!ctx.effectivePermissions.has('accounting.configuration.read')) {
        requireJournalCompany(ctx, 'travel.ticketing.read');
        requireJournalCompany(ctx, 'travel.ticketing.cost');
      }
      return refundRuleDraftSchema.parse(await this.repo.refund(scope, action, null, input));
    }
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.cost');
    if (action === 'save' || action === 'discard')
      requireJournalCompany(ctx, 'travel.ticketing.draft');
    if (action === 'submit' || action === 'withdraw')
      requireJournalCompany(ctx, 'travel.ticketing.draft');
    if (action === 'approve') requireJournalCompany(ctx, 'travel.ticketing.approve', true);
    if (action === 'post') {
      requireJournalCompany(ctx, 'travel.ticketing.post', true);
      requireJournalCompany(ctx, 'accounting.journal.post', true);
    }
    const result = await this.repo.refund(scope, action, id, input);
    if (action === 'rule') return refundRuleDraftSchema.parse(result);
    switch (action) {
      case 'list':
        return ticketRefundPageSchema.parse(result);
      case 'detail':
        return ticketRefundRecordSchema.parse(result);
      case 'sources':
        return ticketRefundSourcesSchema.parse(result);
      case 'source':
        if (!result)
          throw new DomainRuleViolationError({
            code: 'TICKET_NOT_FOUND',
            statusCode: 404,
            message: 'The posted receipt is unavailable.',
          });
        return ticketRefundSourceSchema.parse(result);
      case 'options':
        return ticketRefundOptionsSchema.parse(result);
      case 'operation':
        return z
          .discriminatedUnion('outcome', [
            z.object({
              outcome: z.literal('committed'),
              id: z.uuid(),
              journalId: z.uuid().optional(),
            }),
            z.object({ outcome: z.literal('absent') }),
          ])
          .parse(result);
      default:
        return z.object({ id: z.uuid(), journalId: z.uuid().optional() }).parse(result);
    }
  }

  approveCollectionPolicy(ctx: AuthenticatedRequestContext, input: object) {
    const scope = requireJournalCompany(ctx, 'accounting.configuration.read', true);
    const approvalPermission = ctx.effectivePermissions.has('accounting.configuration.approve')
      ? 'accounting.configuration.approve'
      : 'travel.ticketing.approve';
    requireJournalCompany(ctx, approvalPermission, true);
    return this.repo.write(scope, 'collection-policy', null, input);
  }

  cards(
    ctx: AuthenticatedRequestContext,
    kind: 'options' | 'settings' | 'operation' | 'register',
    id?: string,
  ) {
    const scope = requireJournalCompany(
      ctx,
      kind === 'settings'
        ? 'accounting.posting_config.manage'
        : kind === 'register'
          ? 'accounting.ledger.read'
          : 'travel.master.read',
    );
    if (kind === 'register') requireJournalCompany(ctx, 'travel.ticketing.collect');
    return this.repo.read(scope, `card-${kind}`, id ?? null, {});
  }
  card(ctx: AuthenticatedRequestContext, input: import('@erp/contracts').CardAction) {
    const scope = requireJournalCompany(
      ctx,
      input.action === 'configure'
        ? 'accounting.posting_config.manage'
        : 'travel.ticketing.collect',
      true,
    );
    if (input.action !== 'configure') {
      requireJournalCompany(ctx, 'accounting.ledger.read');
      if (
        input.action === 'settle' ||
        (input.action === 'exception' && ['chargeback', 'recovery'].includes(input.kind))
      )
        requireJournalCompany(ctx, 'accounting.journal.post', true);
      if (input.action === 'exception' && input.kind === 'chargeback')
        requireJournalCompany(ctx, 'travel.ticketing.pay', true);
    }
    return this.repo.write(scope, 'card-action', null, input);
  }
  async credits(ctx: AuthenticatedRequestContext) {
    return creditRegisterSchema.parse(
      await this.repo.read(
        requireJournalCompany(ctx, 'accounting.ledger.read'),
        'credits',
        null,
        {},
      ),
    );
  }

  credit(ctx: AuthenticatedRequestContext, input: CreditInstruction) {
    const review = input.action === 'approve' || input.action === 'reject';
    const scope = requireJournalCompany(ctx, 'accounting.ledger.read');
    requireJournalCompany(
      ctx,
      review ? 'accounting.journal.approve' : 'travel.ticketing.collect',
      true,
    );
    if (
      input.action === 'pay' ||
      input.action === 'request' ||
      (input.action === 'receive' && input.payout)
    )
      requireJournalCompany(ctx, 'travel.ticketing.pay', true);
    if (!review && input.action !== 'withdraw')
      requireJournalCompany(ctx, 'accounting.journal.post', true);
    return this.repo.write(scope, 'party-credit', null, input);
  }

  partyTransfers(ctx: AuthenticatedRequestContext) {
    return this.repo.read(
      requireJournalCompany(ctx, 'accounting.journal.approve'),
      'party-transfers',
      null,
      {},
    );
  }

  decideTransfer(ctx: AuthenticatedRequestContext, input: { decision: string }) {
    if (input.decision === 'approve') requireJournalCompany(ctx, 'accounting.journal.post', true);
    return this.repo.write(
      requireJournalCompany(ctx, 'accounting.journal.approve', true),
      'party-transfer',
      null,
      input,
    );
  }

  configureReceivingAccount(ctx: AuthenticatedRequestContext, input: object) {
    const scope = requireJournalCompany(
      ctx,
      'accounting.posting_config.manage',
      ctx.mfaLevel === 'unknown',
    );
    return this.repo.write(scope, 'receiving-account', null, input);
  }

  async salesRegister(ctx: AuthenticatedRequestContext, query: TicketSaleRegisterQuery) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    if (query.phone) requireJournalCompany(ctx, 'travel.master.read');
    return ticketSaleRegisterSchema.parse(await this.repo.salesRegister(scope, query));
  }

  async findCashCustomers(ctx: AuthenticatedRequestContext, text: string, byPhone: boolean) {
    requireJournalCompany(ctx, 'travel.master.read');
    const scope = requireJournalCompany(
      ctx,
      byPhone ? 'travel.ticketing.draft' : 'travel.reporting.read',
    );
    return cashCustomerMatchesSchema.parse(await this.repo.findCashCustomers(scope, text, byPhone));
  }

  async cashCustomerProfile(ctx: AuthenticatedRequestContext, customerId: string, cursor?: string) {
    requireJournalCompany(ctx, 'travel.master.read');
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.reporting.read');
    const profile = await this.repo.cashCustomerProfile(scope, customerId, cursor);
    if (!profile) {
      throw new DomainRuleViolationError({
        code: 'TICKET_NOT_FOUND',
        statusCode: 404,
        slug: 'cash-customer-unavailable',
        message: 'The cash customer profile is unavailable.',
      });
    }
    return cashCustomerProfileSchema.parse(profile);
  }

  async cashCustomers(ctx: AuthenticatedRequestContext, query: CashCustomerQuery) {
    const scope = requireJournalCompany(ctx, 'travel.reporting.read');
    return cashCustomerReportSchema.parse(await this.repo.cashCustomers(scope, query));
  }

  async receiptLosses(ctx: AuthenticatedRequestContext, mode: 'report' | 'ack', input: object) {
    const scope = requireJournalCompany(ctx, 'travel.reporting.read');
    requireJournalCompany(ctx, 'travel.ticketing.read');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    return receiptLossReportSchema.parse(await this.repo.receiptPermissions(scope, mode, input));
  }
  async receiptPermissions(ctx: AuthenticatedRequestContext, mode: 'save' | 'read', input: object) {
    const scope = requireJournalCompany(ctx, 'identity.role.assign', mode === 'save');
    return receiptUserPolicySchema.parse(await this.repo.receiptPermissions(scope, mode, input));
  }

  async pricing(ctx: AuthenticatedRequestContext, input?: object) {
    const scope = requireJournalCompany(ctx, 'platform.company.update', !!input);
    return receiptPricingSchema.parse(
      await this.repo.ticketPricing(scope, input ? 'save' : 'read', input ?? {}),
    );
  }
  async commissionTax(ctx: AuthenticatedRequestContext, query: object) {
    requireJournalCompany(ctx, 'travel.reporting.read');
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.cost');
    return commissionReportSchema.parse(await this.repo.ticketPricing(scope, 'statement', query));
  }

  async reportDefaults(ctx: AuthenticatedRequestContext) {
    return ticketReportDefaultsSchema.parse(
      await this.repo.reportDefaults(requireJournalCompany(ctx, 'accounting.configuration.read')),
    );
  }

  async compare(
    ctx: AuthenticatedRequestContext,
    mode: TicketCompareMode,
    query: TicketCompareQuery,
  ) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    const result = await this.repo.compare(scope, mode, query);
    return mode === 'sources'
      ? ticketCompareSourcesSchema.parse(result)
      : ticketCompareDatabaseSchema.parse(result);
  }

  async compareRefunds(ctx: AuthenticatedRequestContext, dates: TicketCompareDates) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.cost');
    return ticketRefundCompareDatabaseSchema.parse(await this.repo.compareRefunds(scope, dates));
  }

  async master(ctx: AuthenticatedRequestContext, mode: TicketMasterMode, input: object) {
    const manage = mode !== 'list' && mode !== 'receipt-options';
    const scope = requireJournalCompany(
      ctx,
      manage ? 'travel.master.manage' : 'travel.master.read',
      manage && ctx.mfaLevel === 'unknown',
    );
    if (mode === 'create' || mode === 'routine-save') {
      const entry =
        mode === 'create' ? ticketMasterCreateSchema.parse(input) : routineEntrySchema.parse(input);
      if (entry.code === undefined && entry.kind !== 'carrier') {
        return this.repo.master(scope, mode, {
          ...entry,
          code: ticketDirectoryCode(entry.kind, entry.operationId),
        });
      }
    }
    const result = await this.repo.master(scope, mode, input);
    return mode === 'receipt-options' ? ticketReceiptOptionsSchema.parse(result) : result;
  }

  saveParty(
    ctx: AuthenticatedRequestContext,
    id: string | null,
    input: TicketPartyInput,
    masterEntry = false,
  ) {
    const scope = requireJournalCompany(
      ctx,
      'travel.master.manage',
      !masterEntry || ctx.mfaLevel === 'unknown',
    );
    if (
      (input.profile === undefined) !== (input.expectedProfileVersion === undefined) ||
      (input.profile && input.kind === 'supplier') ||
      (!id && input.expectedProfileVersion !== undefined && input.expectedProfileVersion !== 0)
    )
      throw new DomainRuleViolationError({
        statusCode: 422,
        code: 'PARTY_PROFILE_INVALID',
        slug: 'party-profile-invalid',
        message: 'Check the party type and private profile version.',
      });
    if (input.autoCreatePayable && (id !== null || input.kind !== 'supplier' || input.control)) {
      throw new DomainRuleViolationError({
        statusCode: 422,
        code: 'PARTY_CONTROL_INVALID',
        slug: 'party-control-invalid',
        message:
          'Use automatic payable creation only for a new supplier without an existing account.',
      });
    }
    if (input.control || input.autoCreatePayable)
      requireJournalCompany(ctx, 'accounting.control_account.manage', true);
    if (input.autoCreatePayable) requireJournalCompany(ctx, 'accounting.account.create', true);
    if (id && !input.code) {
      throw new DomainRuleViolationError({
        statusCode: 422,
        code: 'PARTY_CODE_REQUIRED',
        slug: 'party-code-required',
        message: 'Use the existing code when updating a party.',
      });
    }
    return this.repo.writeParty(
      scope,
      id,
      {
        ...input,
        code: input.code ?? ticketDirectoryCode(input.kind, input.operationId),
      },
      masterEntry,
    );
  }

  partyProfile(ctx: AuthenticatedRequestContext, id: string, masterEntry = false) {
    const scope = requireJournalCompany(
      ctx,
      'travel.master.manage',
      !masterEntry || ctx.mfaLevel === 'unknown',
    );
    return this.repo.readPartyProfile(scope, id, masterEntry);
  }

  createWalkInSale(ctx: AuthenticatedRequestContext, input: WalkInSaleCreate) {
    requireJournalCompany(ctx, 'travel.ticketing.draft');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    const scope = requireJournalCompany(ctx, 'travel.master.manage', ctx.mfaLevel === 'unknown');
    return this.repo.createWalkInSale(scope, input);
  }

  write(
    ctx: AuthenticatedRequestContext,
    action: TicketWrite,
    id: string | null,
    input: object,
    draft?: Pick<TicketDraft, 'kind'>,
  ) {
    const permission: PermissionCode =
      action === 'approve'
        ? 'travel.ticketing.approve'
        : action === 'post'
          ? 'travel.ticketing.post'
          : action.startsWith('party-')
            ? 'travel.master.manage'
            : draft?.kind === 'supplier_correction'
              ? 'travel.ticketing.correct'
              : draft?.kind === 'supplier_payment'
                ? 'travel.ticketing.pay'
                : draft?.kind === 'sale'
                  ? 'travel.ticketing.draft'
                  : draft?.kind === 'receipt'
                    ? 'travel.ticketing.collect'
                    : 'travel.ticketing.read';
    const scope = requireJournalCompany(
      ctx,
      permission,
      action === 'approve' || action === 'post' || action.startsWith('party-'),
    );
    if (action === 'post-change') {
      requireJournalCompany(ctx, 'travel.ticketing.post', true);
      requireJournalCompany(ctx, 'accounting.journal.post', true);
    }
    if (action === 'correct-receipt' || action === 'post-change') {
      requireJournalCompany(ctx, 'travel.master.read');
      requireJournalCompany(ctx, 'travel.ticketing.read', true);
      if ('collectionPlan' in input) requireJournalCompany(ctx, 'travel.ticketing.collect');
    }
    if ('applyCredit' in input) {
      requireJournalCompany(ctx, 'travel.ticketing.collect', true);
      requireJournalCompany(ctx, 'accounting.journal.post', true);
    }
    if (action === 'post') requireJournalCompany(ctx, 'accounting.journal.post', true);
    if (action === 'create' && 'postVoucher' in input && input.postVoucher === true) {
      requireJournalCompany(ctx, 'travel.ticketing.post', true);
      requireJournalCompany(ctx, 'accounting.journal.post', true);
      requireJournalCompany(ctx, 'accounting.journal.create');
      requireJournalCompany(ctx, 'accounting.ledger.read');
    }
    if (
      draft?.kind === 'sale' ||
      draft?.kind === 'supplier_payment' ||
      draft?.kind === 'supplier_correction'
    )
      requireJournalCompany(ctx, 'travel.ticketing.cost');
    return this.repo.write(scope, action, id, input);
  }

  read(ctx: AuthenticatedRequestContext, view: TicketRead, id: string | null, input: object = {}) {
    const permission =
      view === 'lookups'
        ? 'travel.master.read'
        : view === 'supplier-items'
          ? 'travel.ticketing.pay'
          : view === 'open-items' || view === 'collection-source' || view === 'collection-sources'
            ? 'travel.ticketing.collect'
            : 'travel.ticketing.read';
    return this.repo.read(requireJournalCompany(ctx, permission), view, id, input);
  }

  async receiptControls(ctx: AuthenticatedRequestContext, input: object) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    return receiptControlReportSchema.parse(
      await this.repo.read(scope, 'receipt-controls', null, input),
    );
  }
  async receiptControl(ctx: AuthenticatedRequestContext, input: ReceiptControlInput) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read', true);
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    if (input.action === 'settings')
      requireJournalCompany(ctx, 'accounting.posting_config.manage', true);
    else if (input.action === 'decide' && ['approve', 'reject'].includes(input.decision))
      requireJournalCompany(ctx, 'travel.ticketing.approve', true);
    else {
      requireJournalCompany(ctx, 'travel.ticketing.draft');
      requireJournalCompany(ctx, 'travel.ticketing.post', true);
      requireJournalCompany(ctx, 'accounting.journal.post', true);
      if (
        'change' in input &&
        (input.change.kind === 'payment' ||
          (input.change.kind === 'batch' &&
            input.change.changes.some((part) => part.kind === 'payment')))
      )
        requireJournalCompany(ctx, 'travel.ticketing.collect', true);
    }
    return receiptControlResultSchema.parse(
      await this.repo.write(scope, 'receipt-control', null, input),
    );
  }
  async ticketIssuance(ctx: AuthenticatedRequestContext, input: TicketIssuanceQuery) {
    const scope = requireJournalCompany(ctx, 'travel.reporting.read');
    return ticketIssuanceSummarySchema.parse(await this.repo.ticketIssuance(scope, input));
  }

  async report(
    ctx: AuthenticatedRequestContext,
    view: 'dashboard' | 'receivables' | 'payables' | 'statement',
    id: string | null,
    query: TicketReportQuery,
  ) {
    const scope = requireJournalCompany(ctx, 'travel.reporting.read');
    const { cursor, ...dates } = query;
    const binding = JSON.stringify([
      scope.tenantId,
      scope.companyId,
      view,
      id,
      dates.asOf,
      dates.from,
      dates.to,
    ]);
    let after: z.output<typeof cursorPayload> | undefined;
    if (cursor) {
      try {
        after = cursorPayload.parse(
          JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown,
        );
      } catch {
        invalidCursor();
      }
      if (
        after.binding !== binding ||
        !(view === 'statement' ? financialDay : unsigned).safeParse(after.key[0]).success
      )
        invalidCursor();
    }
    const result = await this.repo.read(scope, view, id, {
      ...dates,
      includeCash: ctx.effectivePermissions.has('accounting.ledger.read'),
      ...(after && { after }),
    });
    if (view === 'dashboard') return result;
    const { next, ...report } = pageShape.parse(result);
    return {
      ...report,
      nextCursor: next
        ? Buffer.from(
            JSON.stringify({ key: next, version: report.version, binding }),
            'utf8',
          ).toString('base64url')
        : null,
    };
  }
}
