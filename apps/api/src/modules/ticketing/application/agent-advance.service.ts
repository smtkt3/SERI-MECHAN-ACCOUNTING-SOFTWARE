import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AgentAdvanceCommand, AgentAdvanceDraft } from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany, type ResolvedCompanyAccountingContext } from '../../accounting';
import { TicketingService } from './ticketing.service';

export const AGENT_ADVANCE_REPOSITORY = Symbol('AGENT_ADVANCE_REPOSITORY');
export interface AgentAdvanceRepository {
  list(scope: ResolvedCompanyAccountingContext, agentId: string): Promise<AgentAdvanceDraft[]>;
  save(
    scope: ResolvedCompanyAccountingContext,
    agentId: string,
    currency: string,
    command: AgentAdvanceCommand,
  ): Promise<AgentAdvanceDraft>;
}

const lookup = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  customers: z.array(z.object({ id: z.uuid(), kind: z.string(), active: z.boolean() })),
});

@Injectable()
export class AgentAdvanceService {
  constructor(
    private readonly ticketing: TicketingService,
    @Inject(AGENT_ADVANCE_REPOSITORY) private readonly repo: AgentAdvanceRepository,
  ) {}

  async list(ctx: AuthenticatedRequestContext, id: string, code: string) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.collect');
    await this.agent(ctx, id, code, false);
    return { items: await this.repo.list(scope, id) };
  }

  async save(ctx: AuthenticatedRequestContext, id: string, command: AgentAdvanceCommand) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.collect');
    const currency = await this.agent(ctx, id, command.code, true);
    const total = parseFinancialDecimal(command.advance.cash).plus(command.advance.bank).toFixed(4);
    try {
      parseFinancialDecimal(total, 'NON_NEGATIVE_MONEY');
    } catch {
      throw new DomainRuleViolationError({
        code: 'ADVANCE_AMOUNT_TOO_LARGE',
        statusCode: 422,
        message: 'The combined cash and bank amount exceeds the supported precision.',
      });
    }
    return this.repo.save(scope, id, currency, command);
  }

  private async agent(
    ctx: AuthenticatedRequestContext,
    id: string,
    code: string,
    activeOnly: boolean,
  ) {
    const data = lookup.parse(await this.ticketing.read(ctx, 'lookups', null, { search: code }));
    if (
      !data.customers.some(
        (party) => party.id === id && party.kind === 'agent' && (party.active || !activeOnly),
      )
    ) {
      throw new DomainRuleViolationError({
        code: 'ADVANCE_AGENT_UNAVAILABLE',
        statusCode: 404,
        message: 'Choose an active agent in the selected company to record an advance.',
      });
    }
    return data.currency;
  }
}
