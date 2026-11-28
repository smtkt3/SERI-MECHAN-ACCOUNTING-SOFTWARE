/**
 * Pure domain lifecycle rules for Tenants, Legal Companies, Branches & Departments (Phase 03 Section 20).
 *
 * FUTURE DEPENDENCY NOTE (Section 20):
 * Before deactivating a legal company in production accounting phases (Phase 05+),
 * the Central Accounting Engine & Treasury modules will register a pre-deactivation
 * hook verifying zero unposted journals, open accounting periods, unsettled BSP/AR/AP
 * obligations, or active bank balances. Phase 03 enforces structural lifecycle &
 * optimistic concurrency invariants without fabricating premature financial balance checks.
 */

export interface LifecycleRuleResult {
  readonly allowed: boolean;
  readonly code?: string;
  readonly message?: string;
}

export function canDeactivateCompany(currentStatus: string): LifecycleRuleResult {
  if (currentStatus === 'inactive') {
    return {
      allowed: false,
      code: 'COMPANY_ALREADY_INACTIVE',
      message: 'Legal company is already deactivated.',
    };
  }
  return { allowed: true };
}

export function canDeactivateBranch(currentStatus: string): LifecycleRuleResult {
  if (currentStatus === 'inactive') {
    return {
      allowed: false,
      code: 'BRANCH_ALREADY_INACTIVE',
      message: 'Operational branch is already deactivated.',
    };
  }
  return { allowed: true };
}

export function canDeactivateDepartment(currentStatus: string): LifecycleRuleResult {
  if (currentStatus === 'inactive') {
    return {
      allowed: false,
      code: 'DEPARTMENT_ALREADY_INACTIVE',
      message: 'Department is already deactivated.',
    };
  }
  return { allowed: true };
}

export function assertExpectedVersion(expected: number, actual: number): LifecycleRuleResult {
  if (expected !== actual) {
    return {
      allowed: false,
      code: 'OPTIMISTIC_LOCK_CONFLICT',
      message: `Record version conflict: expected version ${String(expected)} but current version is ${String(actual)}.`,
    };
  }
  return { allowed: true };
}
