import { Inject, Injectable } from '@nestjs/common';
import { allowsSection, type StaffChatRequest, type StaffChatResponse } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const STAFF_CHAT = Symbol('STAFF_CHAT');
export interface StaffChatScope {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
}
export interface StaffChatRepository {
  exchange(scope: StaffChatScope, input: StaffChatRequest): Promise<StaffChatResponse>;
}
@Injectable()
export class StaffChatService {
  constructor(
    @Inject(STAFF_CHAT) private readonly repo: StaffChatRepository,
    private readonly policy: AuthorizationPolicyService,
  ) {}
  exchange(ctx: AuthenticatedRequestContext, input: StaffChatRequest) {
    this.policy.assertAuthorized(ctx, { permission: 'platform.company.read', isWrite: true });
    if (
      !ctx.tenantId ||
      !ctx.companyId ||
      ctx.scopeLevel !== 'company' ||
      ctx.branchId ||
      ctx.roleCodes.includes('external_auditor') ||
      !allowsSection(ctx.sectionAccess, '/chat') ||
      (input.action === 'room' && !allowsSection(ctx.sectionAccess, '/chat', 'edit')) ||
      ((input.action === 'help' ||
        input.action === 'room' ||
        input.action === 'react' ||
        input.action === 'send' ||
        (input.action === 'sync' && input.typing)) &&
        !allowsSection(ctx.sectionAccess, '/chat', 'create'))
    ) {
      throw new DomainRuleViolationError({
        code: 'CHAT_SCOPE',
        statusCode: 403,
        slug: 'chat-scope',
        message: 'Staff chat is unavailable in this workspace.',
      });
    }
    return this.repo.exchange(
      {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        actorId: ctx.userId,
        subject: ctx.externalSubject,
      },
      input,
    );
  }
}
