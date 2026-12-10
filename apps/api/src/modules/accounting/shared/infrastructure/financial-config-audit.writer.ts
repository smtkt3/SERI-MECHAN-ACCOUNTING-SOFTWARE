import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@erp/database';
import { getCurrentCorrelationId } from '@erp/observability';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';

export interface FinancialConfigAuditInput {
  readonly tenantId: string;
  readonly companyId: string;
  readonly actorUserId: string;
  readonly actorSubject?: string | null;
  readonly entityType: string;
  readonly entityId: string;
  readonly action: string;
  readonly policyVersion?: number | null;
  readonly previousValues?: Record<string, unknown> | null;
  readonly newValues?: Record<string, unknown> | null;
  readonly reason?: string | null;
  readonly correlationId?: string;
}

const REDACTED_KEYS = new Set([
  'password',
  'token',
  'secret',
  'apikey',
  'authorization',
  'cookie',
  'privatekey',
]);

function sanitizeJsonSnapshot(
  input: Record<string, unknown> | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (!input) {
    return Prisma.DbNull;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      clean[k] = '[REDACTED]';
    } else {
      clean[k] = v;
    }
  }
  return clean as Prisma.InputJsonValue;
}

/**
 * Append-Only Financial Configuration Audit Writer (Phase 04 Section 28).
 * ALWAYS executes inside the caller's active Prisma interactive transaction (`tx`) so
 * financial configuration changes and their required audit trail commit atomically or roll back together.
 */
@Injectable()
export class FinancialConfigAuditWriter {
  async recordInTransaction(
    tx: Prisma.TransactionClient,
    event: FinancialConfigAuditInput,
  ): Promise<string> {
    const correlationId = event.correlationId ?? getCurrentCorrelationId() ?? randomUUID();

    const created = await tx.financialConfigurationEvent.create({
      data: {
        tenantId: event.tenantId,
        companyId: event.companyId,
        actorUserId: event.actorUserId,
        actorSubject: event.actorSubject ?? null,
        entityType: event.entityType,
        entityId: event.entityId,
        action: event.action,
        policyVersion: event.policyVersion ?? null,
        previousValues: sanitizeJsonSnapshot(event.previousValues),
        newValues: sanitizeJsonSnapshot(event.newValues),
        reason: event.reason ?? null,
        correlationId,
      },
      select: { id: true },
    });

    return created.id;
  }
}

export function mappedAccountEligibilityConflict(): DomainRuleViolationError {
  return new DomainRuleViolationError({
    statusCode: 409,
    slug: 'mapped-account-eligibility-conflict',
    code: 'MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT',
    message:
      'Deactivate or replace incompatible active mappings before changing account eligibility.',
  });
}

const accountGroupProblems = [
  {
    code: 'ACCOUNT_GROUP_IN_USE',
    status: 409,
    field: null,
    message: 'Move the assigned accounts before deleting this reporting category.',
  },
  {
    code: 'ACCOUNT_GROUP_NOT_ASSIGNABLE',
    status: 422,
    field: 'accountGroupId',
    message: 'Choose an active reporting category of the same group type.',
  },
  {
    code: 'ACCOUNT_GROUP_DUPLICATE',
    status: 409,
    field: 'name',
    message: 'A reporting category with this name already exists under this group type.',
  },
  {
    code: 'INVALID_ACCOUNT_GROUP_TARGET',
    status: 422,
    field: 'targetId',
    message: 'Choose a different active reporting category of the same group type.',
  },
] as const;

export function accountGroupError(code: (typeof accountGroupProblems)[number]['code']) {
  const problem = accountGroupProblems.find((item) => item.code === code);
  if (!problem) throw new Error('Unknown account group problem code.');
  return new DomainRuleViolationError({
    code,
    slug: code.toLowerCase().replaceAll('_', '-'),
    statusCode: problem.status,
    message: problem.message,
    ...(problem.field && {
      fieldErrors: [{ field: problem.field, code, message: problem.message }],
    }),
  });
}

/**
 * Translates PostgreSQL constraint and trigger errors into RFC 9457 domain errors.
 */
export function rethrowAccountingDbError(error: unknown, fallbackMessage: string): never {
  if (error instanceof DomainRuleViolationError) {
    throw error;
  }

  const rawMsg = error instanceof Error ? error.message : String(error);
  const pgCode = extractPgErrorCode(error);

  const groupProblem = accountGroupProblems.find(({ code }) => rawMsg.includes(code));
  if (groupProblem) throw accountGroupError(groupProblem.code);

  if (
    /MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT|Cannot deactivate account referenced by an active/i.test(
      rawMsg,
    )
  ) {
    throw mappedAccountEligibilityConflict();
  }

  if (pgCode === '40P01' || pgCode === '40001' || pgCode === '55P03' || pgCode === 'P2034') {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'financial-configuration-concurrency-conflict',
      code: 'FINANCIAL_CONFIGURATION_CONCURRENCY_CONFLICT',
      message: 'The transaction was aborted due to a concurrent change. Refresh before retrying.',
    });
  }

  if (/POSTING_MAPPING_OUTSIDE_ACCOUNT_DATES/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'posting-mapping-outside-account-dates',
      code: 'POSTING_MAPPING_OUTSIDE_ACCOUNT_DATES',
      message: 'Posting mapping starts after its account expires.',
    });
  }

  if (/ADJUSTMENT_PERIOD_YEAR_END_CONFLICT/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'adjustment-period-year-end-conflict',
      code: 'ADJUSTMENT_PERIOD_YEAR_END_CONFLICT',
      message: 'The adjustment period must remain on the last day of the financial year.',
    });
  }

  if (pgCode === '23P01' || /POLICY_EFFECTIVE_DATE_OVERLAP|overlaps an existing/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'date-range-overlap',
      code: /POLICY_EFFECTIVE_DATE_OVERLAP/i.test(rawMsg)
        ? 'POLICY_EFFECTIVE_DATE_OVERLAP'
        : 'DATE_RANGE_OVERLAP',
      message: /POLICY_EFFECTIVE_DATE_OVERLAP/i.test(rawMsg)
        ? 'Approved or superseded accounting policy version effective dates cannot overlap.'
        : 'The supplied date range overlaps an existing financial year or ordinary period.',
    });
  }

  if (
    pgCode === '23505' ||
    /Unique constraint failed|duplicate key|Duplicate active|Only one active approved/i.test(rawMsg)
  ) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'duplicate-financial-record',
      code: 'DUPLICATE_FINANCIAL_RECORD',
      message:
        'A conflicting financial master-data record with the same unique key already exists.',
    });
  }

  if (/COA_CYCLE_DETECTED|circular parent-child/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'account-hierarchy-cycle',
      code: 'COA_CYCLE_DETECTED',
      message: 'Circular parent-child account hierarchy is strictly prohibited.',
    });
  }

  if (/Cannot convert a group account with child accounts/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'group-has-children',
      code: 'GROUP_ACCOUNT_HAS_CHILDREN',
      message: 'Cannot convert a group account that has child accounts into a posting account.',
    });
  }

  if (/Parent account must be a group account/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'parent-not-group-account',
      code: 'PARENT_MUST_BE_GROUP_ACCOUNT',
      message: 'Parent account must be a non-posting group account.',
    });
  }

  if (/Child account classification .* must match parent/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'incompatible-parent-classification',
      code: 'INCOMPATIBLE_PARENT_CLASSIFICATION',
      message: 'Child account root classification must match its parent account classification.',
    });
  }

  if (/hierarchy depth cannot exceed 8|beyond maximum depth of 8/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'hierarchy-depth-exceeded',
      code: 'COA_MAX_DEPTH_EXCEEDED',
      message: 'Chart of accounts hierarchy depth cannot exceed 8 levels.',
    });
  }

  if (/active child accounts exist/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'account-in-use',
      code: 'ACCOUNT_REFERENCED_OR_HAS_CHILDREN',
      message: 'Account cannot be deactivated while it has active child accounts.',
    });
  }

  if (
    /Approved or immutable historical exchange rate|Superseded historical exchange rate/i.test(
      rawMsg,
    )
  ) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'exchange-rate-immutable',
      code: 'EXCHANGE_RATE_IMMUTABLE',
      message: 'Approved or superseded historical exchange rate records are immutable.',
    });
  }

  if (/Approved accounting policy version|Superseded accounting policy version/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'policy-version-immutable',
      code: 'POLICY_VERSION_IMMUTABLE',
      message: 'Approved or superseded accounting policy versions are immutable.',
    });
  }

  if (/Control account purpose .* requires classification/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'invalid-control-account-classification',
      code: 'INVALID_CONTROL_ACCOUNT_CLASSIFICATION',
      message: 'Selected account classification is incompatible with the control account purpose.',
    });
  }

  if (/falls outside parent financial year boundaries/i.test(rawMsg)) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'period-outside-financial-year',
      code: 'PERIOD_OUTSIDE_FINANCIAL_YEAR',
      message: 'Accounting period dates must remain within parent financial year boundaries.',
    });
  }

  if (pgCode === '23503' || pgCode === 'P2003') {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'invalid-reference',
      code: 'INVALID_FINANCIAL_REFERENCE',
      message:
        'Referenced parent, company, currency, or account does not exist within authorised scope.',
    });
  }

  if (pgCode === '23514' || pgCode === '42501') {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'financial-constraint-violation',
      code: 'FINANCIAL_CONSTRAINT_VIOLATION',
      message: fallbackMessage,
    });
  }

  throw error;
}

function extractPgErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const e = error as {
    code?: string;
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
    cause?: { code?: string; originalCode?: string };
  };
  return (
    e.meta?.driverAdapterError?.cause?.originalCode ??
    e.cause?.originalCode ??
    e.cause?.code ??
    e.code
  );
}
