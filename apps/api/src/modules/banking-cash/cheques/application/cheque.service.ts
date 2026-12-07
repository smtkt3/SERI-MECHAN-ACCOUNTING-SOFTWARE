import { Inject, Injectable } from '@nestjs/common';
import type {
  ChequeRecord,
  ChequeRegister,
  ChequeRegisterQuery,
  RecordCheque,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';

export const CHEQUE_REPOSITORY = Symbol('CHEQUE_REPOSITORY');

export interface ChequeScope {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
  correlationId: string;
}

export interface ChequeRepository {
  register(scope: ChequeScope, query: ChequeRegisterQuery): Promise<ChequeRegister>;
  record(scope: ChequeScope, input: RecordCheque): Promise<ChequeRecord>;
}

@Injectable()
export class ChequeService {
  constructor(
    @Inject(CHEQUE_REPOSITORY) private readonly repository: ChequeRepository,
    private readonly authorization: AuthorizationPolicyService,
  ) {}

  register(ctx: AuthenticatedRequestContext, query: ChequeRegisterQuery) {
    return this.repository.register(this.company(ctx), query);
  }

  record(ctx: AuthenticatedRequestContext, input: RecordCheque) {
    const scope = this.company(ctx);
    this.authorization.assertAuthorized(ctx, {
      permission: 'accounting.journal.create',
      isWrite: true,
    });
    return this.repository.record(scope, input);
  }

  private company(ctx: AuthenticatedRequestContext): ChequeScope {
    const { tenantId, companyId, branchId, scopeLevel, userId, externalSubject, correlationId } =
      ctx;
    if (!tenantId || !companyId || branchId !== null || scopeLevel !== 'company')
      throw new DomainRuleViolationError({
        code: 'INSUFFICIENT_SCOPE',
        statusCode: 403,
        slug: 'insufficient-scope',
        message: 'Select an authorised legal company.',
      });
    this.authorization.assertAuthorized(ctx, { permission: 'accounting.ledger.read' });
    return { tenantId, companyId, actorId: userId, subject: externalSubject, correlationId };
  }
}
