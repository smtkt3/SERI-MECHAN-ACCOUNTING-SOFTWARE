import { Inject, Injectable } from '@nestjs/common';
import type {
  OffsetPaginatedResult,
  WorkspaceEvent,
  WorkspaceEventFields,
  WorkspaceEventQuery,
  WorkspaceEventUpdate,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const WORKSPACE_EVENT_REPOSITORY = Symbol('WORKSPACE_EVENT_REPOSITORY');
export interface WorkspaceEventCompany {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
  correlationId: string;
}
export interface WorkspaceEventPort {
  list(
    company: WorkspaceEventCompany,
    query: WorkspaceEventQuery,
  ): Promise<OffsetPaginatedResult<WorkspaceEvent>>;
  save(
    company: WorkspaceEventCompany,
    input: WorkspaceEventFields,
    edit?: { id: string; version: number },
  ): Promise<WorkspaceEvent>;
}
@Injectable()
export class WorkspaceEventService {
  constructor(
    @Inject(WORKSPACE_EVENT_REPOSITORY) private readonly repository: WorkspaceEventPort,
    private readonly authorization: AuthorizationPolicyService,
  ) {}

  list(ctx: AuthenticatedRequestContext, query: WorkspaceEventQuery) {
    this.authorization.assertAuthorized(ctx, {
      permission: 'identity.permission.read',
      minScope: 'company',
    });
    return this.repository.list(this.company(ctx), query);
  }

  create(ctx: AuthenticatedRequestContext, input: WorkspaceEventFields) {
    this.assertWrite(ctx);
    return this.repository.save(this.company(ctx), input);
  }

  update(
    ctx: AuthenticatedRequestContext,
    id: string,
    { version, ...input }: WorkspaceEventUpdate,
  ) {
    this.assertWrite(ctx);
    return this.repository.save(this.company(ctx), input, { id, version });
  }

  private assertWrite(ctx: AuthenticatedRequestContext) {
    this.authorization.assertAuthorized(ctx, {
      permission: 'identity.permission.read',
      minScope: 'company',
    });
    this.authorization.assertAuthorized(ctx, {
      permission: 'identity.role.assign',
      minScope: 'company',
      isWrite: true,
      requireMfa: true,
    });
  }

  private company(ctx: AuthenticatedRequestContext): WorkspaceEventCompany {
    if (ctx.scopeLevel !== 'company' || !ctx.tenantId || !ctx.companyId || ctx.branchId) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        code: 'INSUFFICIENT_SCOPE',
        slug: 'insufficient-scope',
        message: 'Choose a legal company to manage workspace events.',
      });
    }
    return {
      tenantId: ctx.tenantId,
      companyId: ctx.companyId,
      actorId: ctx.userId,
      subject: ctx.externalSubject,
      correlationId: ctx.correlationId,
    };
  }
}
