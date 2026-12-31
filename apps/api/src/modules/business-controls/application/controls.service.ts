import { Inject, Injectable } from '@nestjs/common';
import {
  controlPermissions,
  type ControlCommand,
  type ControlArea,
  type ControlQuery,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const CONTROLS = Symbol('CONTROLS');
export interface ControlScope {
  tenantId: string;
  companyId: string;
  actorId: string;
  subject: string;
}
export type ControlRequest = ControlCommand | ({ action: 'list' } & ControlQuery);
export interface ControlPort {
  run(scope: ControlScope, area: ControlArea, input: ControlRequest): Promise<unknown>;
}
export function controlError(message: string, statusCode = 409) {
  return new DomainRuleViolationError({
    code: 'EXPENSE_REQUEST',
    slug: 'control-request',
    statusCode,
    message,
  });
}
@Injectable()
export class ControlsService {
  constructor(
    @Inject(CONTROLS) private readonly repo: ControlPort,
    private readonly auth: AuthorizationPolicyService,
  ) {}
  run(ctx: AuthenticatedRequestContext, area: ControlArea, input: ControlRequest) {
    for (const permission of controlPermissions(area))
      this.auth.assertAuthorized(ctx, {
        permission: permission as Parameters<
          AuthorizationPolicyService['assertAuthorized']
        >[1]['permission'],
        isWrite: false,
      });
    if ('sourcing' in input) {
      if (area !== 'collections' || ctx.branchView?.id || ctx.branchView?.companyWide === false)
        throw controlError('Select all branches for ticket sourcing.', 403);
      this.auth.assertAuthorized(ctx, { permission: 'travel.master.read', isWrite: false });
      this.auth.assertAuthorized(ctx, { permission: 'travel.ticketing.cost', isWrite: false });
    } else if ('customer' in input) {
      if (area !== 'collections')
        throw controlError('Select collections for customer management.', 422);
      this.auth.assertAuthorized(ctx, { permission: 'travel.master.read', isWrite: false });
    } else if ('supplier' in input) {
      if (area !== 'collections')
        throw controlError('Select collections for supplier management.', 422);
      this.auth.assertAuthorized(ctx, { permission: 'travel.master.read', isWrite: false });
      this.auth.assertAuthorized(ctx, { permission: 'travel.ticketing.cost', isWrite: false });
      if (input.action !== 'list')
        this.auth.assertAuthorized(ctx, { permission: 'accounting.journal.create', isWrite: true });
    } else if ('agent' in input) {
      if (area !== 'collections')
        throw controlError('Select collections for agent management.', 422);
      this.auth.assertAuthorized(ctx, { permission: 'travel.master.read', isWrite: false });
      if (input.action !== 'list') {
        this.auth.assertAuthorized(ctx, {
          permission:
            input.action === 'agent-rule'
              ? 'travel.master.manage'
              : input.action === 'agent-approve' || input.action === 'agent-decline'
                ? 'travel.ticketing.approve'
                : 'travel.ticketing.draft',
          isWrite: true,
        });
      }
    } else if (input.action !== 'list')
      this.auth.assertAuthorized(ctx, {
        permission: ['approve', 'return'].includes(input.action)
          ? 'accounting.journal.approve'
          : 'accounting.journal.create',
        isWrite: true,
      });
    if (
      !ctx.tenantId ||
      !ctx.companyId ||
      ctx.scopeLevel !== 'company' ||
      ctx.branchId ||
      (ctx.branchView?.companyWide === false &&
        !(
          area === 'daily-cash' &&
          ctx.branchView.id &&
          (input.action === 'list' ||
            (['count', 'approve', 'return'].includes(input.action) &&
              'stamp' in input &&
              input.stamp))
        ))
    )
      throw controlError('Select an authorised company workspace.', 403);
    return this.repo.run(
      {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        actorId: ctx.userId,
        subject: ctx.externalSubject,
      },
      area,
      input,
    );
  }
}
