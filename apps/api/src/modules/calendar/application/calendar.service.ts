import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  CalendarAccountsQuery,
  CalendarFinish,
  CalendarQuery,
  CalendarSave,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const CALENDAR_REPOSITORY = Symbol('CALENDAR_REPOSITORY');
export interface CalendarScope {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
}
export interface CalendarRepository {
  list(scope: CalendarScope, query: CalendarQuery): Promise<unknown>;
  accounts(scope: CalendarScope, query: CalendarAccountsQuery): Promise<unknown>;
  version(scope: CalendarScope): Promise<unknown>;
  save(scope: CalendarScope, input: CalendarSave): Promise<unknown>;
  claim(scope: CalendarScope): Promise<unknown>;
  finish(scope: CalendarScope, input: CalendarFinish): Promise<unknown>;
}

@Injectable()
export class CalendarService {
  constructor(
    @Inject(CALENDAR_REPOSITORY) private readonly repo: CalendarRepository,
    private readonly authorization: AuthorizationPolicyService,
  ) {}

  list(ctx: AuthenticatedRequestContext, query: CalendarQuery) {
    return this.repo.list(this.company(ctx, false), query);
  }
  accounts(ctx: AuthenticatedRequestContext, query: CalendarAccountsQuery) {
    return this.repo.accounts(this.company(ctx, false), query);
  }

  version(ctx: AuthenticatedRequestContext) {
    return this.repo.version(this.company(ctx, false));
  }

  save(ctx: AuthenticatedRequestContext, input: CalendarSave) {
    return this.repo.save(this.company(ctx, true), input);
  }
  claim(ctx: AuthenticatedRequestContext, token: string | undefined) {
    return this.repo.claim(this.worker(ctx, token));
  }
  finish(ctx: AuthenticatedRequestContext, token: string | undefined, input: CalendarFinish) {
    return this.repo.finish(this.worker(ctx, token), input);
  }

  private company(ctx: AuthenticatedRequestContext, isWrite: boolean): CalendarScope {
    this.authorization.assertAuthorized(ctx, { permission: 'platform.company.read', isWrite });
    if (!ctx.tenantId || !ctx.companyId || ctx.scopeLevel !== 'company' || ctx.branchId)
      throw new DomainRuleViolationError({
        code: 'CALENDAR_SCOPE',
        statusCode: 403,
        slug: 'calendar-scope',
        message: 'Select an authorised company to open Calendar.',
      });
    return {
      tenantId: ctx.tenantId,
      companyId: ctx.companyId,
      actorId: ctx.userId,
      subject: ctx.externalSubject,
    };
  }

  private worker(ctx: AuthenticatedRequestContext, token: string | undefined) {
    const scope = this.company(ctx, true);
    this.authorization.assertAuthorized(ctx, {
      permission: 'travel.ticketing.draft',
      isWrite: true,
    });
    const secret = Buffer.from(process.env.ERP_CALENDAR_WORKER_TOKEN ?? '');
    const supplied = Buffer.from(token ?? '');
    if (
      secret.length < 32 ||
      secret.length !== supplied.length ||
      !timingSafeEqual(secret, supplied)
    )
      throw new DomainRuleViolationError({
        code: 'CALENDAR_WORKER_NOT_AUTHORISED',
        statusCode: 403,
        slug: 'calendar-worker-not-authorised',
        message: 'The calendar reminder worker is unavailable.',
      });
    return scope;
  }
}
