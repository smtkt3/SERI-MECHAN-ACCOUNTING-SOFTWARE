import { Inject, Injectable } from '@nestjs/common';
import type { ExpenseCommand, ExpenseFile } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const EXPENSES = Symbol('EXPENSES');
export interface ExpenseScope {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
}
export type ExpenseRequest = ExpenseCommand | ExpenseFile | { action: 'list' };
export interface ExpensePort {
  run(scope: ExpenseScope, input: ExpenseRequest): Promise<unknown>;
}
export function expenseError(message: string, statusCode = 409) {
  return new DomainRuleViolationError({
    code: 'EXPENSE_REQUEST',
    slug: 'expense-request',
    statusCode,
    message,
  });
}
@Injectable()
export class ExpenseService {
  constructor(
    @Inject(EXPENSES) private readonly repo: ExpensePort,
    private readonly auth: AuthorizationPolicyService,
  ) {}
  run(ctx: AuthenticatedRequestContext, input: ExpenseRequest) {
    const isWrite = input.action !== 'list' && input.action !== 'download';
    this.auth.assertAuthorized(ctx, { permission: 'accounting.ledger.read', isWrite: false });
    this.auth.assertAuthorized(ctx, { permission: 'accounting.account.read', isWrite: false });
    if (isWrite)
      this.auth.assertAuthorized(ctx, { permission: 'accounting.journal.create', isWrite: true });
    if (
      !ctx.tenantId ||
      !ctx.companyId ||
      ctx.scopeLevel !== 'company' ||
      ctx.branchId ||
      ctx.branchView?.companyWide === false
    )
      throw expenseError('Select an authorised company workspace.', 403);
    return this.repo.run(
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
