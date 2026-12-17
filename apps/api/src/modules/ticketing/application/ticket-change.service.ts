import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  type TicketChangeDraft,
  type TicketChangeInput,
  type TicketChangeRequest,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany, type ResolvedCompanyAccountingContext } from '../../accounting';
import { TicketingService } from './ticketing.service';

export const TICKET_CHANGE_REPOSITORY = Symbol('TICKET_CHANGE_REPOSITORY');
export interface StoredTicketChange {
  id: string;
  recordedAt: Date;
  details: TicketChangeInput;
}
export interface TicketChangeRepository {
  list(scope: ResolvedCompanyAccountingContext, saleId: string): Promise<StoredTicketChange[]>;
  save(
    scope: ResolvedCompanyAccountingContext,
    saleId: string,
    request: TicketChangeRequest,
  ): Promise<StoredTicketChange>;
}

const originalSale = z.object({
  document: z.object({
    status: z.literal('posted'),
    kind: z.literal('sale'),
    currency: z.string(),
  }),
  draft: z.object({
    kind: z.literal('sale'),
    lines: z.array(z.object({ ticketNumber: z.string() })),
  }),
});

function view(row: StoredTicketChange, currency: string): TicketChangeDraft {
  const { details } = row;
  const customerChange = parseFinancialDecimal(details.fareDifference)
    .plus(details.taxDifference)
    .plus(details.agencyFee)
    .plus(details.penaltyBearer === 'customer' ? details.airlinePenalty : '0');
  return {
    id: row.id,
    recordedAt: row.recordedAt.toISOString(),
    currency,
    customerChange: customerChange.toFixed(4),
    details,
  };
}

@Injectable()
export class TicketChangeService {
  constructor(
    private readonly ticketing: TicketingService,
    @Inject(TICKET_CHANGE_REPOSITORY) private readonly drafts: TicketChangeRepository,
  ) {}

  async list(ctx: AuthenticatedRequestContext, saleId: string) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    const sale = await this.source(ctx, saleId);
    return {
      items: (await this.drafts.list(scope, saleId)).map((row) =>
        view(row, sale.document.currency),
      ),
    };
  }

  async save(ctx: AuthenticatedRequestContext, saleId: string, request: TicketChangeRequest) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.draft');
    const sale = await this.source(ctx, saleId);
    if (
      !sale.draft.lines.some(({ ticketNumber }) => ticketNumber === request.change.originalTicket)
    ) {
      throw new DomainRuleViolationError({
        code: 'TICKET_CHANGE_SOURCE_MISMATCH',
        statusCode: 422,
        message: 'Choose an original ticket on the posted receipt.',
      });
    }
    return view(await this.drafts.save(scope, saleId, request), sale.document.currency);
  }

  private async source(ctx: AuthenticatedRequestContext, saleId: string) {
    const sale = originalSale.safeParse(await this.ticketing.read(ctx, 'document', saleId));
    if (!sale.success) {
      throw new DomainRuleViolationError({
        code: 'TICKET_CHANGE_SOURCE_UNAVAILABLE',
        statusCode: 404,
        message: 'The posted receipt is unavailable for a ticket change.',
      });
    }
    return sale.data;
  }
}
