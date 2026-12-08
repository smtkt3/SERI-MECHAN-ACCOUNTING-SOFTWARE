import { Inject, Injectable } from '@nestjs/common';
import type { AssetRegister, AssetRegisterQuery, AssetRevision } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const ASSET_REGISTER = Symbol('ASSET_REGISTER');
export interface AssetScope {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
  aal: string;
  correlationId: string;
}

export interface AssetRegisterPort {
  list(scope: AssetScope, query: AssetRegisterQuery): Promise<AssetRegister>;
  operation(
    scope: AssetScope,
    operationId: string,
  ): Promise<{ outcome: 'committed' | 'absent'; id?: string }>;
  save(scope: AssetScope, input: AssetRevision): Promise<{ id: string; version: number }>;
}

@Injectable()
export class AssetRegisterService {
  constructor(
    @Inject(ASSET_REGISTER) private readonly repository: AssetRegisterPort,
    private readonly authorization: AuthorizationPolicyService,
  ) {}

  list(ctx: AuthenticatedRequestContext, query: AssetRegisterQuery) {
    return this.repository.list(this.company(ctx), query);
  }
  operation(ctx: AuthenticatedRequestContext, operationId: string) {
    return this.repository.operation(this.company(ctx), operationId);
  }

  save(ctx: AuthenticatedRequestContext, input: AssetRevision) {
    const scope = this.company(ctx);
    this.authorization.assertAuthorized(ctx, {
      permission: 'accounting.journal.create',
      isWrite: true,
      requireMfa: scope.aal === 'unknown',
    });
    return this.repository.save(scope, input);
  }

  private company(ctx: AuthenticatedRequestContext): AssetScope {
    const {
      tenantId,
      companyId,
      branchId,
      scopeLevel,
      userId,
      externalSubject,
      correlationId,
      mfaLevel,
    } = ctx;
    if (!tenantId || !companyId || branchId !== null || scopeLevel !== 'company')
      throw new DomainRuleViolationError({
        code: 'INSUFFICIENT_SCOPE',
        statusCode: 403,
        slug: 'insufficient-scope',
        message: 'Select an authorised legal company.',
      });
    this.authorization.assertAuthorized(ctx, { permission: 'accounting.ledger.read' });
    return {
      tenantId,
      companyId,
      actorId: userId,
      subject: externalSubject,
      aal: mfaLevel,
      correlationId,
    };
  }
}
