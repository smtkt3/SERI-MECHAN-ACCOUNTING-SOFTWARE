import { Inject, Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type {
  ServiceQuery,
  ServiceTemplateInput,
  ServiceInvoiceInput,
  ServiceActivity,
  PaymentApprovalDecision,
  ApprovalArchiveQuery,
  PaymentApprovalInvoice,
  PaymentApprovalSave,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import {
  requireJournalCompany,
  type ResolvedCompanyAccountingContext,
} from '../../shared/application/company-scope.guard';

export const PAYMENT_APPROVAL_REPOSITORY = Symbol('PAYMENT_APPROVAL_REPOSITORY');

export interface PaymentApprovalStore {
  services(
    scope: ResolvedCompanyAccountingContext,
    action: 'read' | 'template' | 'invoice' | 'activity',
    input: ServiceQuery | ServiceTemplateInput | ServiceInvoiceInput | ServiceActivity,
  ): Promise<unknown>;
  settings(scope: ResolvedCompanyAccountingContext, input?: PaymentApprovalSave): Promise<unknown>;
  inbox(
    scope: ResolvedCompanyAccountingContext,
    id: string | null,
    query?: ApprovalArchiveQuery,
  ): Promise<unknown>;
  decide(
    scope: ResolvedCompanyAccountingContext,
    id: string,
    input: PaymentApprovalDecision,
  ): Promise<unknown>;
  submitInvoice(
    scope: ResolvedCompanyAccountingContext,
    input: PaymentApprovalInvoice,
  ): Promise<unknown>;
  mail(
    scope: ResolvedCompanyAccountingContext,
    action: 'claim' | 'finish',
    input?: object,
  ): Promise<unknown>;
}

@Injectable()
export class PaymentApprovalService {
  constructor(
    @Inject(PAYMENT_APPROVAL_REPOSITORY) private readonly repository: PaymentApprovalStore,
  ) {}

  services(
    ctx: AuthenticatedRequestContext,
    command:
      | { action: 'read'; input: ServiceQuery }
      | { action: 'template'; input: ServiceTemplateInput }
      | { action: 'invoice'; input: ServiceInvoiceInput }
      | { action: 'activity'; input: ServiceActivity },
  ) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    if (command.action === 'template')
      requireJournalCompany(ctx, 'accounting.posting_config.manage');
    if (command.action === 'invoice' || command.action === 'activity') {
      requireJournalCompany(ctx, 'accounting.journal.create');
      requireJournalCompany(ctx, 'travel.ticketing.draft');
    }
    return this.repository.services(
      requireJournalCompany(ctx, 'accounting.ledger.read', command.action !== 'read'),
      command.action,
      command.input,
    );
  }

  settings(ctx: AuthenticatedRequestContext, input?: PaymentApprovalSave) {
    return this.repository.settings(
      requireJournalCompany(
        ctx,
        input ? 'accounting.posting_config.manage' : 'accounting.configuration.read',
        !!input,
      ),
      input,
    );
  }

  inbox(ctx: AuthenticatedRequestContext, id: string | null, query?: ApprovalArchiveQuery) {
    return this.repository.inbox(requireJournalCompany(ctx, 'accounting.ledger.read'), id, query);
  }

  decide(ctx: AuthenticatedRequestContext, id: string, input: PaymentApprovalDecision) {
    return this.repository.decide(
      requireJournalCompany(ctx, 'accounting.ledger.read', true),
      id,
      input,
    );
  }

  submitInvoice(ctx: AuthenticatedRequestContext, input: PaymentApprovalInvoice) {
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    requireJournalCompany(ctx, 'accounting.journal.create');
    return this.repository.submitInvoice(
      requireJournalCompany(ctx, 'travel.ticketing.draft'),
      input,
    );
  }

  mail(
    ctx: AuthenticatedRequestContext,
    token: string | undefined,
    action: 'claim' | 'finish',
    input?: object,
  ) {
    const expected = Buffer.from(process.env.ERP_CALENDAR_WORKER_TOKEN ?? '');
    const supplied = Buffer.from(token ?? '');
    if (
      expected.length < 32 ||
      expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied)
    ) {
      throw new DomainRuleViolationError({
        code: 'PAYMENT_MAIL_WORKER_DENIED',
        statusCode: 403,
        slug: 'payment-mail-worker-denied',
        message: 'The payment approval email worker is unavailable.',
      });
    }
    return this.repository.mail(
      requireJournalCompany(ctx, 'travel.ticketing.draft'),
      action,
      input,
    );
  }
}
