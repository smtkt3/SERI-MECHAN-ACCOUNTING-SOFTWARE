import type { PermissionCode, PermissionScopeLevel } from './registry';

export const SYSTEM_ROLE_CODES = [
  'platform_super_admin',
  'tenant_admin',
  'company_admin',
  'finance_controller',
  'senior_accountant',
  'accountant',
  'accounts_assistant',
  'treasury_officer',
  'cashier',
  'travel_ops_officer',
  'hr_payroll_officer',
  'branch_manager',
  'approving_officer',
  'external_auditor',
  'management_viewer',
] as const;

export type SystemRoleCode = (typeof SYSTEM_ROLE_CODES)[number];

export interface SystemRoleTemplate {
  readonly id: string;
  readonly code: SystemRoleCode;
  readonly name: string;
  readonly scopeLevel: PermissionScopeLevel;
  readonly isSystem: true;
  readonly blueprintCanonicalMapping: string;
  readonly description: string;
  readonly permissions: readonly PermissionCode[];
}

export const SCOPE_RANK: Readonly<Record<PermissionScopeLevel, number>> = {
  branch: 1,
  company: 2,
  tenant: 3,
  platform: 4,
};

/**
 * Checks whether an actor operating at `actorScope` has sufficient breadth to govern `targetScope`.
 */
export function isScopeBroadEnough(
  actorScope: PermissionScopeLevel,
  targetScope: PermissionScopeLevel,
): boolean {
  return SCOPE_RANK[actorScope] >= SCOPE_RANK[targetScope];
}

/**
 * Checks whether a role defined at `roleScope` can legally be assigned at `assignmentScope`.
 * - `platform` roles may ONLY be assigned at `platform` scope.
 * - `tenant` roles may ONLY be assigned at `tenant` scope.
 * - `company` roles may be assigned at `company` or narrowed to `branch` scope, NEVER escalated to `tenant`.
 * - `branch` roles may ONLY be assigned at `branch` scope.
 */
export function isRoleAssignableAtScope(
  roleScope: PermissionScopeLevel,
  assignmentScope: PermissionScopeLevel,
): boolean {
  if (roleScope === 'platform') {
    return assignmentScope === 'platform';
  }
  if (assignmentScope === 'platform') {
    return false;
  }
  if (roleScope === 'branch') {
    return assignmentScope === 'branch';
  }
  if (roleScope === 'company') {
    return assignmentScope === 'company' || assignmentScope === 'branch';
  }
  // tenant role
  return assignmentScope === 'tenant';
}

/**
 * 15 Reconciled Canonical System Role Templates (Phase 03 Section 15 + Blueprint V2 p. 61).
 * Mirrors Migration 03 (`20261128090000_phase03_identity_org_rbac_audit`) 1:1.
 */
export const SYSTEM_ROLE_TEMPLATES: readonly SystemRoleTemplate[] = [
  {
    id: '01937000-0000-7200-8000-000000000001',
    code: 'platform_super_admin',
    name: 'Platform Super Administrator',
    scopeLevel: 'platform',
    isSystem: true,
    blueprintCanonicalMapping: 'PLATFORM_ADMIN',
    description:
      'Platform SaaS governance and tenant onboarding only; zero default access to subscriber financial records.',
    permissions: [
      'platform.tenant.read',
      'platform.tenant.manage',
      'identity.role.read',
      'identity.permission.read',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000002',
    code: 'tenant_admin',
    name: 'Tenant Administrator',
    scopeLevel: 'tenant',
    isSystem: true,
    blueprintCanonicalMapping: 'TENANT_ADMIN (SaaS tenant governance)',
    description:
      'Full tenant organisation, company, branch, department, user, role and security audit administration.',
    permissions: [
      'platform.tenant.read',
      'platform.company.read',
      'platform.company.create',
      'platform.company.update',
      'platform.company.deactivate',
      'platform.branch.read',
      'platform.branch.create',
      'platform.branch.update',
      'platform.branch.deactivate',
      'platform.department.read',
      'platform.department.manage',
      'identity.user.read',
      'identity.user.invite',
      'identity.user.suspend',
      'identity.membership.read',
      'identity.membership.manage',
      'identity.role.read',
      'identity.role.create',
      'identity.role.update',
      'identity.role.assign',
      'identity.permission.read',
      'identity.invitation.read',
      'identity.invitation.cancel',
      'security.audit.read',
      'accounting.configuration.read',
      'accounting.financial_year.read',
      'accounting.period.read',
      'accounting.account.read',
      'accounting.currency.read',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000003',
    code: 'company_admin',
    name: 'Company Administrator',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'COMPANY_ADMIN (legal-entity admin)',
    description:
      'Company-scoped branch, department, user invitation, membership and role assignment administration.',
    permissions: [
      'platform.tenant.read',
      'platform.company.read',
      'platform.company.update',
      'platform.branch.read',
      'platform.branch.create',
      'platform.branch.update',
      'platform.branch.deactivate',
      'platform.department.read',
      'platform.department.manage',
      'identity.user.read',
      'identity.user.invite',
      'identity.membership.read',
      'identity.membership.manage',
      'identity.role.read',
      'identity.role.assign',
      'identity.permission.read',
      'identity.invitation.read',
      'identity.invitation.cancel',
      'security.audit.read',
      'accounting.configuration.read',
      'accounting.financial_year.read',
      'accounting.period.read',
      'accounting.account.read',
      'accounting.currency.read',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000004',
    code: 'finance_controller',
    name: 'Finance Controller',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'FINANCE_CONTROLLER',
    description:
      'Financial oversight, COA, period controls, reconciliation and journal/BSP approvals (SoD enforced).',
    permissions: [
      'platform.tenant.read',
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'platform.department.manage',
      'security.audit.read',
      'accounting.coa.manage',
      'accounting.configuration.read',
      'accounting.configuration.manage',
      'accounting.financial_year.read',
      'accounting.financial_year.manage',
      'accounting.period.read',
      'accounting.period.manage',
      'accounting.period.lock',
      'accounting.period.reopen',
      'accounting.account.read',
      'accounting.ledger.read',
      'accounting.account.create',
      'accounting.account.update',
      'accounting.account.deactivate',
      'accounting.account.import',
      'accounting.account.export',
      'accounting.control_account.manage',
      'accounting.posting_config.manage',
      'accounting.currency.read',
      'accounting.currency.manage',
      'accounting.exchange_rate.manage',
      'accounting.document_numbering.manage',
      'accounting.dimension.manage',
      'accounting.journal.approve',
      'accounting.journal.post',
      'accounting.journal.reverse',
      'accounting.journal.backdate',
      'airlines.bsp.reconcile',
      'airlines.bsp.approve',
      'reporting.financial.export',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000005',
    code: 'senior_accountant',
    name: 'Senior Accountant',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'FINANCE_CONTROLLER / AR_AP_CLERK (senior)',
    description:
      'Journal preparation, review, reversals and BSP reconciliation subject to maker-checker SoD.',
    permissions: [
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'accounting.configuration.read',
      'accounting.financial_year.read',
      'accounting.period.read',
      'accounting.account.read',
      'accounting.ledger.read',
      'accounting.account.create',
      'accounting.account.export',
      'accounting.currency.read',
      'accounting.exchange_rate.manage',
      'accounting.dimension.manage',
      'accounting.journal.create',
      'accounting.journal.post',
      'accounting.journal.reverse',
      'accounting.journal.backdate',
      'airlines.bsp.reconcile',
      'reporting.financial.export',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000006',
    code: 'accountant',
    name: 'Accountant',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'AR_AP_CLERK (accounting)',
    description: 'General accounting journal drafting, AR/AP processing and reconciliation prep.',
    permissions: [
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'accounting.configuration.read',
      'accounting.financial_year.read',
      'accounting.period.read',
      'accounting.account.read',
      'accounting.ledger.read',
      'accounting.currency.read',
      'accounting.exchange_rate.manage',
      'accounting.journal.create',
      'finance.payment.create',
      'airlines.bsp.reconcile',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000007',
    code: 'accounts_assistant',
    name: 'Accounts Assistant',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'AR_AP_CLERK (junior)',
    description:
      'Operational AR/AP voucher drafting and routine clerical support without approval.',
    permissions: [
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'finance.payment.create',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000008',
    code: 'treasury_officer',
    name: 'Treasury Officer',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'TREASURY_DIRECTOR (payment release)',
    description:
      'Payment release and bank account management strictly separated from payment preparation.',
    permissions: [
      'platform.company.read',
      'platform.branch.read',
      'finance.payment.release',
      'finance.bank_account.manage',
      'payroll.run.release',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000009',
    code: 'cashier',
    name: 'Cashier',
    scopeLevel: 'branch',
    isSystem: true,
    blueprintCanonicalMapping: 'CASHIER',
    description:
      'Branch-scoped walk-in receipt collection and shift closing without self-variance approval.',
    permissions: ['platform.branch.read', 'platform.department.read', 'travel.order.manage'],
  },
  {
    id: '01937000-0000-7200-8000-000000000010',
    code: 'travel_ops_officer',
    name: 'Travel Operations Officer',
    scopeLevel: 'branch',
    isSystem: true,
    blueprintCanonicalMapping: 'SALES_TICKETING',
    description:
      'Branch-scoped travel order and ticketing operations without GL posting authority.',
    permissions: ['platform.branch.read', 'platform.department.read', 'travel.order.manage'],
  },
  {
    id: '01937000-0000-7200-8000-000000000011',
    code: 'hr_payroll_officer',
    name: 'HR and Payroll Officer',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'HR_PAYROLL',
    description:
      'Company-scoped Malaysian payroll run preparation separated from payroll approval and release.',
    permissions: [
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'payroll.run.prepare',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000012',
    code: 'branch_manager',
    name: 'Branch Manager',
    scopeLevel: 'branch',
    isSystem: true,
    blueprintCanonicalMapping: 'BRANCH_MANAGER (operational oversight)',
    description: 'Branch-scoped operational oversight and branch metadata management.',
    permissions: [
      'platform.branch.read',
      'platform.branch.update',
      'platform.department.read',
      'travel.order.manage',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000013',
    code: 'approving_officer',
    name: 'Approving Officer',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'TREASURY_DIRECTOR (independent approver)',
    description:
      'Independent approval authority for financial policies, FX rates, payments, journals, BSP and payroll runs (maker != approver).',
    permissions: [
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'accounting.configuration.read',
      'accounting.configuration.approve',
      'accounting.financial_year.read',
      'accounting.period.read',
      'accounting.account.read',
      'accounting.ledger.read',
      'accounting.currency.read',
      'accounting.exchange_rate.approve',
      'accounting.journal.approve',
      'finance.payment.approve',
      'airlines.bsp.approve',
      'payroll.run.approve',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000014',
    code: 'external_auditor',
    name: 'External Auditor',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'EXTERNAL_AUDITOR',
    description:
      'Strictly read-only scoped access for external financial and security audit review.',
    permissions: [
      'platform.tenant.read',
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'identity.role.read',
      'identity.permission.read',
      'security.audit.read',
      'audit.evidence.read',
      'accounting.configuration.read',
      'accounting.financial_year.read',
      'accounting.period.read',
      'accounting.account.read',
      'accounting.ledger.read',
      'accounting.currency.read',
    ],
  },
  {
    id: '01937000-0000-7200-8000-000000000015',
    code: 'management_viewer',
    name: 'Management Viewer',
    scopeLevel: 'company',
    isSystem: true,
    blueprintCanonicalMapping: 'MANAGEMENT_VIEWER (read-only executive)',
    description:
      'Strictly read-only executive visibility across authorised company structures and reports.',
    permissions: [
      'platform.tenant.read',
      'platform.company.read',
      'platform.branch.read',
      'platform.department.read',
      'accounting.configuration.read',
      'accounting.financial_year.read',
      'accounting.period.read',
      'accounting.account.read',
      'accounting.ledger.read',
      'accounting.account.export',
      'accounting.currency.read',
      'reporting.financial.export',
    ],
  },
] as const;

const SYSTEM_ROLE_MAP = new Map<string, SystemRoleTemplate>(
  SYSTEM_ROLE_TEMPLATES.map((r) => [r.code, r]),
);

export function getSystemRoleTemplate(code: string): SystemRoleTemplate | undefined {
  return SYSTEM_ROLE_MAP.get(code);
}
