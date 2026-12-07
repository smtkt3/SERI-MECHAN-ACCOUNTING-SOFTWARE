import {
  refundPostingTermsSchema,
  type RefundPostingTerms,
  type RefundPolicyVersion,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { toIsoDateString } from '../../shared/domain/accounting-policies';

export function policyConflict(message: string): never {
  throw new DomainRuleViolationError({
    code: 'REFUND_POLICY_CONFLICT',
    statusCode: 409,
    slug: 'refund-policy-conflict',
    message,
  });
}

export function objectPayload(value: Prisma.JsonValue | null): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function refundVersion(row: {
  id: string;
  policyVersion: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  status: RefundPolicyVersion['status'] | 'draft';
  policyPayload: Prisma.JsonValue;
  createdByUserId: string;
  professionalApprovalRef: string | null;
  changeReason: string | null;
}): RefundPolicyVersion {
  if (row.status === 'draft')
    throw new Error('A draft is not a published or submitted policy version.');
  const payload = objectPayload(row.policyPayload);
  const sale = objectPayload(payload.ticketingV1 ?? null);
  const terms = refundPostingTermsSchema.safeParse(payload.ticketRefundV1);
  const settings = objectPayload(payload.ticketRefundV1 ?? null);
  return {
    id: row.id,
    number: row.policyVersion,
    from: toIsoDateString(row.effectiveFrom),
    to: row.effectiveTo ? toIsoDateString(row.effectiveTo) : null,
    status: row.status,
    terms: terms.success ? terms.data : null,
    reason: row.changeReason,
    approvalRef: row.professionalApprovalRef,
    preparer: row.createdByUserId,
    refundSubmission:
      typeof settings.settingsBasePolicyId === 'string' &&
      settings.settingsSubmissionVersion === row.policyVersion,
    compatibleSale: sale.recognition === 'principal_gross',
    revenue: typeof sale.revenueAccountId === 'string' ? sale.revenueAccountId : null,
    cost: typeof sale.costAccountId === 'string' ? sale.costAccountId : null,
  };
}

export async function lockRefundConfiguration(
  tx: Prisma.TransactionClient,
  tenant: string,
  company: string,
) {
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock_shared(hashtextextended('accounting_calendar:' || ${tenant}::text || ':' || ${company}::text,0))`,
  );
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock_shared(hashtextextended('accounting_coa:' || ${tenant}::text || ':' || ${company}::text,0))`,
  );
}

export async function validateRefundAccounts(
  tx: Prisma.TransactionClient,
  tenant: string,
  company: string,
  currency: string,
  effective: Date,
  terms: RefundPostingTerms,
) {
  const ids = [...new Set([terms.feeAccountId, terms.penaltyRecoveryAccountId])];
  const count = await tx.account.count({
    where: {
      tenantId: tenant,
      companyId: company,
      id: { in: ids },
      status: 'active',
      classification: 'income',
      isPostingAccount: true,
      isControlAccount: false,
      isContra: false,
      normalBalance: 'credit',
      AND: [
        { OR: [{ currencyCode: null }, { currencyCode: currency }] },
        { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: effective } }] },
        { OR: [{ effectiveTo: null }, { effectiveTo: { gte: effective } }] },
      ],
    },
  });
  if (count !== ids.length)
    policyConflict(
      'Choose active company income posting accounts valid for the currency and effective date.',
    );
}
