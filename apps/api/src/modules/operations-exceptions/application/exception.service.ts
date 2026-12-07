import { Inject, Injectable } from '@nestjs/common';
import type {
  ExceptionAction,
  ExceptionActionName,
  ExceptionExport,
  ExceptionListQuery,
  ExceptionPolicyUpdate,
} from '@erp/contracts';
import type { PermissionCode } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { EXCEPTION_REPOSITORY, type ExceptionPort } from './exception.port';

const actionPermission: Record<ExceptionActionName, PermissionCode> = {
  assign: 'operations.exceptions.assign',
  claim: 'operations.exceptions.work',
  start: 'operations.exceptions.work',
  comment: 'operations.exceptions.work',
  snooze: 'operations.exceptions.work',
  request_verification: 'operations.exceptions.work',
  resolve: 'operations.exceptions.verify',
  accept_risk: 'operations.exceptions.verify',
  reopen: 'operations.exceptions.verify',
  cancel: 'operations.exceptions.verify',
};

const dispositionLabel = {
  verified: 'Verified closure',
  accepted_risk: 'Accepted risk',
  cancelled: 'Cancelled case',
} as const;

const conditionLabel = {
  active: 'Active source requiring follow-up',
  cleared: 'Source cleared',
  unavailable: 'Source unavailable',
} as const;

function cell(value: string | null, exactAmount = false) {
  const plain = value ?? '';
  const protectedText =
    !exactAmount && /^[\s\p{Cc}\ufeff]*[=+\-@]/u.test(plain) ? "'" + plain : plain;
  return '"' + protectedText.replaceAll('"', '""') + '"';
}

@Injectable()
export class OperationalExceptionService {
  constructor(
    @Inject(EXCEPTION_REPOSITORY) private readonly repo: ExceptionPort,
    private readonly authorization: AuthorizationPolicyService,
  ) {}

  page(ctx: AuthenticatedRequestContext, query: ExceptionListQuery) {
    this.allow(ctx, 'operations.exceptions.read');
    return this.repo.page(ctx, query);
  }

  summary(ctx: AuthenticatedRequestContext) {
    this.allow(ctx, 'operations.exceptions.read');
    return this.repo.summary(ctx);
  }

  detail(ctx: AuthenticatedRequestContext, id: string) {
    this.allow(ctx, 'operations.exceptions.read');
    return this.repo.detail(ctx, id);
  }

  async export(
    ctx: AuthenticatedRequestContext,
    query: ExceptionListQuery,
  ): Promise<ExceptionExport> {
    this.allow(ctx, 'operations.exceptions.export');
    const rows = await this.repo.exportRows(ctx, query);
    const amountColumn = 'Amount';
    const headerColumns = [
      'Priority',
      'Exception reference',
      'Exception title',
      'Category',
      'Source document reference',
      'Source identifier',
      amountColumn,
      'Currency',
      'Responsible department',
      'Assigned employee',
      'Detected',
      'Source due date',
      'Follow-up deadline',
      'Task status',
      'Closure disposition',
      'Source condition',
      'Recommended action',
    ];
    const header = headerColumns.map((value) => cell(value)).join(',');
    const entries = rows.map((r) =>
      [
        r.severity,
        r.reference,
        r.title,
        r.category,
        r.sourceReference,
        r.sourceId,
        r.amount,
        r.currency,
        r.department,
        r.reassignmentRequired ? 'Reassignment required' : r.assigneeName,
        r.detectedAt,
        r.sourceDueDate,
        r.deadline,
        r.status,
        r.disposition ? dispositionLabel[r.disposition] : null,
        conditionLabel[r.sourceCondition],
        r.recommendedAction,
      ]
        .map((value, index) => cell(value, headerColumns[index] === amountColumn))
        .join(','),
    );
    return { csv: [header, ...entries].join('\r\n') + '\r\n', count: rows.length };
  }

  edit(ctx: AuthenticatedRequestContext, id: string, action: ExceptionAction) {
    this.allow(ctx, actionPermission[action.action], true);
    return this.repo.edit(ctx, id, action);
  }

  scan(ctx: AuthenticatedRequestContext) {
    this.allow(ctx, 'operations.exceptions.scan', true);
    return this.repo.scan(ctx);
  }

  policy(ctx: AuthenticatedRequestContext, update?: ExceptionPolicyUpdate) {
    this.allow(
      ctx,
      update ? 'operations.exceptions.configure' : 'operations.exceptions.read',
      Boolean(update),
    );
    return this.repo.policy(ctx, update);
  }

  private allow(ctx: AuthenticatedRequestContext, permission: PermissionCode, isWrite = false) {
    if (ctx.scopeLevel !== 'company' || !ctx.tenantId || !ctx.companyId || ctx.branchId) {
      throw new DomainRuleViolationError({
        code: 'EXCEPTION_SCOPE_REQUIRED',
        message: 'Choose a legal company to work with operational exceptions.',
        statusCode: 403,
      });
    }
    this.authorization.assertAuthorized(ctx, {
      permission: 'operations.exceptions.read',
      minScope: 'company',
    });
    this.authorization.assertAuthorized(ctx, { permission, minScope: 'company', isWrite });
  }
}
