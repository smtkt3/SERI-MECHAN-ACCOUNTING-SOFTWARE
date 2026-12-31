import { brandingPath, companyPrintingSchema } from './company-printing';
import { z } from 'zod';
import { bspConfigCommand, bspFeedConfig } from './bsp';
import {
  CreateInvitationRequestSchema,
  CreateRoleRequestSchema,
  UpdateRoleRequestSchema,
  updateWorkspaceAuthenticatorSchema,
} from './iam';

// Explicit operations shared by the Dhaka private relay and API guard. These
// are transport boundaries, never grants. The API still resolves membership, the
// company edition, permissions, assurance and each workflow's posting policy.
// Provider links, tenant administration and worker routes do not belong here.
const operations = new Map<string, WorkspaceOperation>();
type WorkspaceOperation =
  | 'read'
  | 'search'
  | 'directory'
  | 'service-read'
  | 'service-write'
  | 'payroll-read'
  | 'payroll-write'
  | 'workspace-read'
  | 'workspace-write';

function register(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  operation: WorkspaceOperation,
  prefix: string,
  paths: readonly string[],
) {
  for (const path of paths) {
    const key = method + ' ' + prefix + path;
    if (operations.has(key)) throw new Error('Duplicate workspace route ' + key);
    operations.set(key, operation);
  }
}

const ticket = 'travel/ticketing/';
const accounting = 'accounting/';
const workflow = accounting + 'journal-workflows/';
const payroll = 'business/payroll';
register('GET', 'read', '', ['me', 'me/permissions', 'companies/:id']);
register('GET', 'read', ticket, [
  'lookups',
  'masters',
  'masters/routine',
  'masters/receipt-options',
  'receipt-pricing',
  'receipt-permissions',
  'receipt-losses',
  'commission-tax',
  'masters/operations/:id',
  'documents',
  'documents/:id',
  'reports/dashboard',
  'reports/ticket-issuance',
  'reports/receivables',
  'reports/payables',
  'cash-customers',
  'cash-customers/:id',
  'statements/:id',
  'parties/:id/profile',
]);
register('POST', 'search', ticket, [
  'sales-register',
  'cash-customers/search',
  'cash-customers/phone',
]);
register('POST', 'directory', ticket, ['masters', 'parties']);
register('PATCH', 'directory', ticket, ['masters', 'parties/:id']);

register('GET', 'payroll-read', payroll, ['', '/runs/:id']);
register('POST', 'payroll-write', payroll, [
  '/advances',
  '/advances/:id/review',
  '/advances/:id/release',
  '/attendance',
  '/preview',
  '/employees',
  '/settings',
  '/settings/approve',
  '/runs',
  '/runs/:id/review',
  '/runs/:id/release',
]);
register('GET', 'service-read', accounting, [
  'service-vouchers',
  'payment-approvals',
  'payment-approvals/:id',
  'accounts',
  'ledger/management',
  'ledger/journals',
  'ledger/journals/:id',
  'ledger/account',
  'ledger/trial-balance',
  'journal-workflows/:id/approval-context',
]);
register('POST', 'service-write', accounting, [
  'service-vouchers/template',
  'service-vouchers/invoice',
  'service-vouchers/activity',
  'payment-approvals/:id/decision',
]);

register('GET', 'workspace-read', ticket, [
  'receipt-controls',
  'cards',
  'cards/options',
  'cards/settings',
  'cards/operations/:id',
  'credits',
  'party-transfers',
  'collection-sources',
  'collection-sources/:id',
  'compare',
  'compare/sources',
  'documents/:id/ticket-changes',
  'open-items/:id',
  'operations/:id',
  'parties/:id/advance-drafts',
  'refunds/:id',
  'refunds/compare',
  'refunds/operations/:id',
  'refunds/options',
  'refunds/rule',
  'refunds/rule/finance-review',
  'refunds/sources/:id',
  'report-defaults',
  'supplier-items/:id',
  'vouchers',
  'vouchers/:id',
]);
register('POST', 'workspace-read', ticket, ['refunds/search', 'refunds/sources/search']);
// Master Entry uses these paths even outside the HQ rehearsal. Require the
// same assurance as a write for private profiles and actor-only reconciliation.
// The password-only POST masters/routine stays unavailable.
register('GET', 'workspace-write', ticket, [
  'masters/routine/parties/:id/profile',
  'masters/routine/operations/:id',
]);
register('POST', 'workspace-write', ticket, [
  'receipt-pricing',
  'receipt-permissions',
  'receipt-losses',
  'receipt-controls',
  'cards',
  'credits',
  'party-transfers',
  'masters/routine/parties',
  'documents',
  'documents/:id/ticket-changes',
  ...['check', 'submit', 'approve', 'post', 'cancel', 'withdraw'].map(
    (op) => 'documents/:id/' + op,
  ),
  'parties/:id/advance-drafts',
  'parties/:id/disable',
  'receiving-accounts',
  'refunds',
  ...['discard', 'submit', 'approve', 'post', 'withdraw'].map((op) => 'refunds/:id/' + op),
  'vouchers',
]);
register('PATCH', 'workspace-write', ticket, ['documents/:id', 'refunds/:id', 'refunds/rule']);

register('GET', 'workspace-read', accounting, [
  'accounts/groups',
  'accounts/tree',
  'bank-reconciliations/:id',
  'bank-reconciliations/:id/ledger',
  'close-reviews/:id',
  'configuration/readiness',
  'configuration/refund-policy',
  'control-accounts',
  'currencies',
  'dimensions',
  'exchange-rates',
  'exchange-rates/receipt',
  'financial-years',
  'financial-years/:id/periods',
  'journal-workflows',
  'ledger/financial-statements',
  'ledger/journals/search',
  'payment-approvals/settings',
  'posting-configuration',
]);
register('GET', 'workspace-read', workflow, [
  'contra-accounts',
  'direct',
  'receive-register',
  'receive-options',
  ':id',
  ':id/history',
  ':id/revisions/:revision',
  ':id/reviews/:id',
]);
register('POST', 'workspace-write', accounting, [
  'accounts',
  'accounts/groups',
  'accounts/:id/deactivate',
  'bank-reconciliations/:id',
  'close-reviews/:id',
  'close-reviews/:id/approve',
  'configuration/refund-policy/submit',
  'configuration/refund-policy/approve',
  'configuration/refund-policy/officer-approval',
  'exchange-rates',
  'exchange-rates/receipt',
  'exchange-rates/:id/approve',
  'financial-years',
  'financial-years/:id/generate-periods',
  'journal-workflows',
  'journal-workflows/direct',
  'journal-workflows/reversals',
  'payment-approvals/settings',
  'payment-approvals/invoices',
]);
register('POST', 'workspace-write', workflow + ':id/', [
  'submit',
  'review',
  'approve',
  'reject',
  'withdraw',
  'cancel',
  'post',
  'reconcile',
]);
register('PATCH', 'workspace-write', accounting, [
  'accounts/:id',
  'control-accounts',
  'financial-years/:id',
  'journal-workflows/:id/draft',
  'journal-workflows/:id/reversal-draft',
  'posting-configuration',
]);
register('PUT', 'workspace-write', accounting, ['currencies']);

register('GET', 'workspace-read', '', [
  'workspace/usage',
  'assets/register',
  'assets/register/operations/:id',
  'departments',
  'invitations',
  'me/branches',
  'operations/calendar',
  'operations/calendar/accounts',
  'business/expenses',
  'business/controls/daily-cash',
  'business/controls/collections',
  'business/controls/fixed-assets',
  'business/controls/profit-leakage',
  'operations/calendar/version',
  'operations/exceptions',
  'operations/exceptions/:id',
  'operations/exceptions/export',
  'operations/exceptions/policy',
  'operations/exceptions/summary',
  'permissions',
  'roles',
  'security-audit-events',
  'users',
  'users/section-history',
  'users/branch-access',
  'users/:id/company-access',
  'users/:id/sections',
  'workspace-events',
]);
register('POST', 'workspace-read', '', ['finance/cheques/search']);
register('POST', 'workspace-write', '', [
  'users/branch-access',
  'branches',
  'branches/:id/deactivate',
  'assets/register',
  'finance/cheques',
  'operations/calendar',
  'operations/chat',
  'business/expenses',
  'business/expenses/file',
  'business/controls/daily-cash',
  'business/controls/collections',
  'business/controls/fixed-assets',
  'business/controls/profit-leakage',
  'operations/exceptions/scan',
  'role-assignments',
  'role-assignments/:id/revoke',
  'users/:id/sections',
  'workspace-events',
]);
register('PATCH', 'workspace-write', '', [
  'branches/:id',
  'operations/exceptions/:id',
  'operations/exceptions/policy',
  'workspace-events/:id',
]);

const uuid = z.uuid();
// The normal RoleEditor issues tenant-scoped commands to maintain company
// templates. Keep that exception separate from the company records allowlist.
export const dhakaCustomRolePrefix = 'custom-';
const companyRole = CreateRoleRequestSchema.omit({ code: true })
  .extend({ scopeLevel: z.literal('company') })
  .strict();
const roleChange = UpdateRoleRequestSchema.strict();
const invitation = CreateInvitationRequestSchema.omit({ branchId: true })
  .extend({ scopeLevel: z.literal('company'), companyId: uuid })
  .strict();
const empty = z.strictObject({});

export function dhakaStaffOperation(
  method: string,
  path: string,
  body: unknown,
  companyId?: string,
) {
  if (companyId === undefined) {
    if (method === 'GET' && path === 'me/permissions' && body === undefined) return 'permissions';
    if (method === 'POST' && path === 'roles' && companyRole.safeParse(body).success)
      return 'create';
    if (
      method === 'PATCH' &&
      path.startsWith('roles/') &&
      uuid.safeParse(path.slice('roles/'.length)).success &&
      roleChange.safeParse(body).success
    )
      return 'update';
  } else if (method === 'POST') {
    if (path === 'invitations' && invitation.safeParse(body).data?.companyId === companyId)
      return 'invite';
    if (
      path.startsWith('invitations/') &&
      path.endsWith('/cancel') &&
      uuid.safeParse(path.slice('invitations/'.length, -'/cancel'.length)).success &&
      empty.safeParse(body).success
    )
      return 'cancel';
  }
  return null;
}

// Store an inactive profile only. This sentinel is not a credential. Do not
// accept a live secret reference, a receiver or even a test parser on 4868.
export const dhakaBspDefaults = {
  enabled: false,
  parser: 'unsupported',
  secretRef: 'BSP_SFTP_BD_LOCAL_DISABLED',
} as const;
const localFeed = bspConfigCommand.extend({
  config: bspFeedConfig.extend({
    enabled: z.literal(dhakaBspDefaults.enabled),
    parser: z.literal(dhakaBspDefaults.parser),
    secretRef: z.literal(dhakaBspDefaults.secretRef),
  }),
});

export function dhakaRecordOperation(
  method: string,
  path: string,
  companyId: string,
  body?: unknown,
) {
  if (path === 'workspace-authenticator') {
    return method === 'PATCH' && updateWorkspaceAuthenticatorSchema.safeParse(body).success
      ? 'workspace-write'
      : null;
  }
  if (path === brandingPath) {
    if (method === 'GET' && body === undefined) return 'workspace-read';
    return method === 'PATCH' && companyPrintingSchema.safeParse(body).success
      ? 'workspace-write'
      : null;
  }
  if (path === 'integrations/bsp/settings') {
    if (method === 'GET' && body === undefined) return 'workspace-read';
    return method === 'PATCH' && localFeed.safeParse(body).success ? 'workspace-write' : null;
  }
  if (method === 'GET' && path === 'me/companies') return 'read';
  if (path.startsWith('companies/') && path !== 'companies/' + companyId) return null;
  // Reject encoded separators, query strings, template markers and dot segments
  // before normalising dynamic segments. Never treat an arbitrary suffix as an ID.
  if (!/^[a-zA-Z0-9/-]+$/.test(path)) return null;
  const direct = operations.get(method + ' ' + path);
  if (direct) return direct;
  const parts = path.split('/');
  const key = parts
    .map((part, index) => {
      if (part.length === 36 && uuid.safeParse(part).success) return ':id';
      if (parts[index - 1] === 'revisions' && /^[1-9][0-9]{0,9}$/.test(part)) return ':revision';
      return part;
    })
    .join('/');
  return operations.get(method + ' ' + key) ?? null;
}
