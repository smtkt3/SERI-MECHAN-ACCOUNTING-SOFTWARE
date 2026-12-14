import type { PolicyDecision } from './delegation';

const ALLOW: PolicyDecision = { allowed: true };

function deny(code: string, reason: string): PolicyDecision {
  return { allowed: false, code, reason };
}

export interface MakerCheckerInput {
  readonly makerUserId: string;
  readonly checkerUserId: string;
  readonly operation: string;
}

/**
 * Core Maker-Checker Segregation of Duties (SoD) policy contract (Section 19).
 * Role membership alone is NEVER sufficient — future financial workflow engines MUST
 * evaluate actual creator vs approver identities against document state.
 */
export function evaluateMakerCheckerPolicy(input: MakerCheckerInput): PolicyDecision {
  if (!input.makerUserId || !input.checkerUserId) {
    return deny(
      'SOD_INVALID_PARTICIPANTS',
      `Maker and checker user identifiers are mandatory for ${input.operation}.`,
    );
  }
  if (input.makerUserId === input.checkerUserId) {
    return deny(
      'SOD_SELF_APPROVAL_PROHIBITED',
      `Maker cannot independently approve or finalise their own ${input.operation}.`,
    );
  }
  return ALLOW;
}

export interface PaymentReleaseSeparationInput {
  readonly preparerUserId: string;
  readonly approverUserId: string;
  readonly releaserUserId: string;
}

/**
 * Payment preparation, approval, and bank release separation contract (Section 19 & Blueprint V2 W14).
 */
export function evaluatePaymentReleaseSeparationPolicy(
  input: PaymentReleaseSeparationInput,
): PolicyDecision {
  if (input.approverUserId === input.preparerUserId) {
    return deny(
      'SOD_PAYMENT_SELF_APPROVAL',
      'Payment preparer cannot approve their own payment voucher.',
    );
  }
  if (input.releaserUserId === input.preparerUserId) {
    return deny(
      'SOD_PAYMENT_PREPARER_RELEASE',
      'Payment preparer cannot release their own payment batch.',
    );
  }
  return ALLOW;
}

export interface PayrollSeparationInput {
  readonly preparerUserId: string;
  readonly approverUserId: string;
  readonly releaserUserId?: string;
}

/**
 * Payroll preparation, approval, and disbursement release separation contract (Section 19 & Blueprint V2 W22).
 */
export function evaluatePayrollApprovalSeparationPolicy(
  input: PayrollSeparationInput,
): PolicyDecision {
  if (input.approverUserId === input.preparerUserId) {
    return deny(
      'SOD_PAYROLL_SELF_APPROVAL',
      'HR/Payroll preparer cannot independently approve their own payroll run.',
    );
  }
  if (input.releaserUserId !== undefined) {
    if (input.releaserUserId === input.preparerUserId) {
      return deny(
        'SOD_PAYROLL_PREPARER_RELEASE',
        'Payroll preparer cannot execute bank release for the same payroll run.',
      );
    }
    if (input.releaserUserId === input.approverUserId) {
      return deny(
        'SOD_PAYROLL_APPROVER_RELEASE',
        'Payroll approver must be separated from bank payment release.',
      );
    }
  }
  return ALLOW;
}

export interface PeriodReopenIndependenceInput {
  readonly requesterUserId: string;
  readonly approverUserId: string | null;
  readonly auditReason: string | null;
  readonly mfaVerified: boolean;
  readonly passwordAssuranceAllowed?: boolean;
}

/**
 * Independent financial period reopening policy contract (Section 19 & Section 24).
 */
export function evaluatePeriodReopenIndependencePolicy(
  input: PeriodReopenIndependenceInput,
): PolicyDecision {
  if (!input.mfaVerified && !input.passwordAssuranceAllowed) {
    return deny('MFA_REQUIRED', 'Financial period reopening requires verified MFA (AAL2).');
  }
  if (!input.auditReason || input.auditReason.trim().length < 10) {
    return deny(
      'AUDIT_REASON_REQUIRED',
      'Financial period reopening requires an explicit documented audit justification.',
    );
  }
  if (!input.approverUserId || input.approverUserId === input.requesterUserId) {
    return deny(
      'SOD_PERIOD_REOPEN_INDEPENDENCE',
      'Financial period reopening requires independent approval from another authorised officer.',
    );
  }
  return ALLOW;
}

export interface AuditorReadOnlyInput {
  readonly roleCodes: readonly string[];
  readonly isWriteOperation: boolean;
}

/**
 * Ensures External Auditor roles remain strictly read-only across all financial and administrative records.
 */
export function evaluateAuditorReadOnlyPolicy(input: AuditorReadOnlyInput): PolicyDecision {
  if (input.isWriteOperation && input.roleCodes.includes('external_auditor')) {
    return deny(
      'SOD_AUDITOR_READ_ONLY',
      'External Auditor engagements are strictly read-only and cannot modify financial or security records.',
    );
  }
  return ALLOW;
}

export interface FinancialConfigApprovalInput {
  readonly makerUserId: string;
  readonly approverUserId: string;
  readonly mfaVerified: boolean;
  readonly passwordAssuranceAllowed?: boolean;
  readonly operation: 'financial_configuration_approval' | 'exchange_rate_approval';
}

/**
 * Independent financial policy & FX rate approval Segregation of Duties contract (Phase 04 Sections 25 & 26).
 */
export function evaluateFinancialConfigApprovalPolicy(
  input: FinancialConfigApprovalInput,
): PolicyDecision {
  if (!input.mfaVerified && !input.passwordAssuranceAllowed) {
    return deny('MFA_REQUIRED', `Verified MFA (AAL2) is required for ${input.operation}.`);
  }
  return evaluateMakerCheckerPolicy({
    makerUserId: input.makerUserId,
    checkerUserId: input.approverUserId,
    operation: input.operation,
  });
}
