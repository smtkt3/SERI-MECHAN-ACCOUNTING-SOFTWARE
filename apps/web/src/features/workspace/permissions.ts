import { payrollPermissions } from '@erp/contracts';

export const inboxPermissions = ['operations.exceptions.read'] as const;

export function payrollAccess(permissions: readonly string[]) {
  return {
    canOpenPayroll: payrollPermissions.some((code) => permissions.includes(code)),
    canConfigurePayroll:
      permissions.includes('payroll.run.prepare') || permissions.includes('payroll.run.approve'),
  };
}

export function settingsAccess(permissions: readonly string[], roles: readonly string[]) {
  const has = (code: string) => permissions.includes(code);
  const staffAdmin =
    has('identity.user.read') &&
    has('identity.user.invite') &&
    roles.some((role) => ['company_admin', 'tenant_admin', 'platform_super_admin'].includes(role));
  const financeRuleReview =
    has('accounting.configuration.read') &&
    (has('accounting.refund_policy.approve') ||
      has('accounting.configuration.approve') ||
      has('accounting.posting_config.manage'));
  const canReadRefundRules =
    financeRuleReview || (has('travel.ticketing.read') && has('travel.ticketing.cost'));
  return { staffAdmin, financeRuleReview, canReadRefundRules };
}
export const searchPermissions = [
  'travel.ticketing.read',
  'accounting.ledger.read',
  'travel.ticketing.cost',
] as const;
