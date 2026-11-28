import { Inject, Injectable } from '@nestjs/common';
import type {
  OffsetPaginatedResult,
  SecurityAuditEventDto,
  SecurityAuditQuery,
} from '@erp/contracts';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import {
  SECURITY_AUDIT_REPOSITORY,
  type SecurityAuditRepositoryPort,
} from './security-audit-repository.port';

@Injectable()
export class SecurityAuditQueryService {
  constructor(
    @Inject(SECURITY_AUDIT_REPOSITORY)
    private readonly repo: SecurityAuditRepositoryPort,
    private readonly authz: AuthorizationPolicyService,
  ) {}

  async listSecurityEvents(
    ctx: AuthenticatedRequestContext,
    query: SecurityAuditQuery,
  ): Promise<OffsetPaginatedResult<SecurityAuditEventDto>> {
    this.authz.assertAuthorized(ctx, {
      permission: 'security.audit.read',
      minScope: 'company',
    });
    return this.repo.listSecurityEvents(ctx, query);
  }
}
