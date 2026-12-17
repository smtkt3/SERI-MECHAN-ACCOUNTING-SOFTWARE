import { Inject, Injectable } from '@nestjs/common';
import type { MyInvoisSandboxStatus } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../accounting';
import { TicketingService } from './ticketing.service';

export const MYINVOIS_SANDBOX_CLIENT = Symbol('MYINVOIS_SANDBOX_CLIENT');

export interface MyInvoisStatusClient {
  status(input: {
    tenantId: string;
    companyId: string;
    actorId: string;
    invoiceNumber: string;
    submissionUid: string;
    documentUid: string;
  }): Promise<MyInvoisSandboxStatus>;
}

@Injectable()
export class MyInvoisStatusService {
  constructor(
    private readonly ticketing: TicketingService,
    @Inject(MYINVOIS_SANDBOX_CLIENT) private readonly client: MyInvoisStatusClient,
  ) {}

  async status(
    ctx: AuthenticatedRequestContext,
    invoiceId: string,
    query: { revision: number; submissionUid: string; documentUid: string },
  ) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.cost');
    const record = await this.ticketing.commercialVoucher(ctx, 'detail', { id: invoiceId });
    if (
      !('kind' in record) ||
      record.kind !== 'tax-invoice' ||
      record.currency !== 'MYR' ||
      record.status !== 'ready_for_review' ||
      record.revision !== query.revision
    ) {
      throw new DomainRuleViolationError({
        code: 'MYINVOIS_INVOICE_UNAVAILABLE',
        statusCode: 409,
        message: 'Refresh the saved Malaysian Tax Invoice before checking its sandbox submission.',
      });
    }
    return this.client.status({
      tenantId: scope.tenantId,
      companyId: scope.companyId,
      actorId: scope.actorUserId,
      invoiceNumber: record.number,
      submissionUid: query.submissionUid,
      documentUid: query.documentUid,
    });
  }
}
