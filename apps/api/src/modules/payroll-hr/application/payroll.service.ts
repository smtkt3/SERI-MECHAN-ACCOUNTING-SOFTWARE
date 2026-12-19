import { Inject, Injectable } from '@nestjs/common';
import { payrollPermissions, transactionAssured } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const PAYROLL_REPOSITORY = Symbol('PAYROLL_REPOSITORY');

const permissions = {
  advance: 'payroll.run.prepare',
  'advance-review': 'payroll.run.approve',
  'advance-release': 'payroll.run.release',
  attendance: 'payroll.run.prepare',
  preview: 'payroll.run.prepare',
  policy: 'payroll.run.prepare',
  employee: 'payroll.run.prepare',
  submit: 'payroll.run.prepare',
  'policy-approve': 'payroll.run.approve',
  review: 'payroll.run.approve',
  release: 'payroll.run.release',
} as const;
export type PayrollAction = 'read' | 'detail' | keyof typeof permissions;
export interface PayrollScope {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
  correlation: string;
  aal: string;
}
export interface PayrollRepository {
  execute(
    scope: PayrollScope,
    action: PayrollAction,
    target: string | null,
    input: object,
  ): Promise<unknown>;
}

@Injectable()
export class PayrollService {
  constructor(
    @Inject(PAYROLL_REPOSITORY) private readonly repository: PayrollRepository,
    private readonly authorization: AuthorizationPolicyService,
  ) {}

  execute(
    ctx: AuthenticatedRequestContext,
    action: PayrollAction,
    target: string | null,
    input: object,
  ) {
    const write = action !== 'read' && action !== 'detail';
    const permission = write
      ? permissions[action]
      : payrollPermissions.find((code) => ctx.effectivePermissions.has(code));
    if (
      !permission ||
      !ctx.tenantId ||
      !ctx.companyId ||
      ctx.scopeLevel !== 'company' ||
      ctx.branchId
    ) {
      throw new DomainRuleViolationError({
        code: 'PAYROLL_FORBIDDEN',
        statusCode: 403,
        slug: 'payroll-forbidden',
        message: 'Payroll requires an authorised company payroll role.',
      });
    }
    this.authorization.assertAuthorized(ctx, { permission, isWrite: write, requireMfa: write });
    if (write && !transactionAssured(ctx.mfaLevel, ctx.workspaceAuthenticator)) {
      throw new DomainRuleViolationError({
        code: 'MFA_ASSURANCE_REQUIRED',
        statusCode: 403,
        slug: 'mfa-assurance-required',
        message: 'Verify your identity with the authenticator before saving payroll changes.',
      });
    }
    return this.repository.execute(
      {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        actorId: ctx.userId,
        subject: ctx.externalSubject,
        correlation: ctx.correlationId,
        aal: ctx.mfaLevel,
      },
      action,
      target,
      input,
    );
  }
}
