import { Inject, Injectable } from '@nestjs/common';
import {
  iurFeedSchema,
  iurItemSchema,
  iurPageSchema,
  type IurFeed,
  type IurDelivery,
  type IurDraft,
} from '@erp/contracts';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { ApiConfigService } from '../../../config/api-config.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { requireJournalCompany } from '../../accounting';
import { TICKET_REPOSITORY, type TicketingRepository } from './ticketing.port';

function denied(): never {
  throw new DomainRuleViolationError({
    code: 'SABRE_SCOPE_DENIED',
    statusCode: 403,
    message: 'The IUR feed is unavailable to this identity or company.',
  });
}
const resultSchema = z.object({ id: z.uuid(), replayed: z.boolean().optional() });
@Injectable()
export class SabreIurService {
  private readonly feed?: IurFeed;
  constructor(
    config: ApiConfigService,
    @Inject(TICKET_REPOSITORY) private readonly repo: TicketingRepository,
  ) {
    if (config.raw.SABRE_IUR_FEED) {
      try {
        this.feed = iurFeedSchema.parse(JSON.parse(config.raw.SABRE_IUR_FEED));
      } catch {
        throw new Error('Invalid SABRE_IUR_FEED configuration');
      }
    }
  }
  private scoped(ctx: AuthenticatedRequestContext) {
    if (!this.feed) return undefined;
    return this.feed.tenantId === ctx.tenantId && this.feed.companyId === ctx.companyId
      ? this.feed
      : undefined;
  }
  async receive(ctx: AuthenticatedRequestContext, record: IurDelivery) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.draft');
    const feed = this.scoped(ctx);
    if (!feed) denied();
    if (scope.actorSubject !== feed.actorSubject || (record.pcc && record.pcc !== feed.pcc))
      denied();
    return resultSchema.parse(await this.repo.iur(scope, feed, 'receive', record));
  }
  async list(ctx: AuthenticatedRequestContext, cursor?: string) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    const feed = this.scoped(ctx);
    return feed
      ? iurPageSchema.parse(await this.repo.iur(scope, feed, 'list', { cursor }))
      : { enabled: false, items: [], nextCursor: null };
  }
  async detail(ctx: AuthenticatedRequestContext, id: string) {
    const scope = requireJournalCompany(ctx, 'travel.ticketing.read');
    return iurItemSchema.parse(
      await this.repo.iur(scope, this.scoped(ctx) ?? denied(), 'detail', { id }),
    );
  }
  async draft(ctx: AuthenticatedRequestContext, id: string, input: IurDraft) {
    requireJournalCompany(ctx, 'travel.ticketing.read');
    requireJournalCompany(ctx, 'travel.ticketing.cost');
    const scope = requireJournalCompany(ctx, 'travel.ticketing.draft');
    return resultSchema.parse(
      await this.repo.iur(scope, this.scoped(ctx) ?? denied(), 'draft', { ...input, id }),
    );
  }
}
