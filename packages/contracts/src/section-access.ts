import { z } from 'zod';

export const sectionActions = ['view', 'create', 'edit', 'cancel', 'post', 'print'] as const;
export type SectionAction = (typeof sectionActions)[number];
export const accessScopes = ['company', 'own', 'assigned', 'branch'] as const;
export type AccessScope = (typeof accessScopes)[number];
export const privacyKeys = [
  'cost',
  'margin',
  'customerBalance',
  'supplierBalance',
  'bankBalance',
  'profit',
] as const;
export type PrivacyKey = (typeof privacyKeys)[number];
export interface AccessSection {
  group: string;
  path: string;
  title: string;
  actions: SectionAction[];
  requires: string[];
}
const ledger = 'accounting.ledger.read';
const read = 'travel.ticketing.read';
const cost = read + ' travel.ticketing.cost';
const reports = 'travel.reporting.read';
const master = 'travel.master.read';
const company = 'platform.company.read';
const form = 'create edit cancel print';
const voucher = 'create edit cancel post print';
const manage = 'create edit';
function group(group: string, rows: [string, string, string, string?][]): AccessSection[] {
  return rows.map(([path, title, required, actions]) => ({
    group,
    path,
    title,
    requires: required.split(' ').filter(Boolean),
    actions: sectionActions.filter((a) => a === 'view' || actions?.split(' ').includes(a)),
  }));
}
const accessCatalogue: AccessSection[] = [
  ...group('Workspace', [
    ['/', 'Dashboard', ''],
    ['/calendar', 'Calendar', company, 'create edit cancel'],
    ['/chat', 'Staff chat', company, 'create edit'],
    ['/payroll', 'Payroll', company, 'create edit post print'],
    ['/exceptions', 'Action Centre', 'operations.exceptions.read', 'create edit print'],
  ]),
  ...group('Ticketing', [
    ['/ticketing/compare', 'Compare', cost, 'print'],
    ['/ticketing', 'Receipt', read, voucher],
    ['/ticketing/new-receipt', 'Receive Voucher', read + ' travel.ticketing.collect', voucher],
    ['/ticketing/refund', 'Refund', cost, voucher],
    ['/ticketing/refund-compare', 'Refund Compare', cost, 'print'],
    ['/ticketing/sabre', 'Sabre Imports', read, 'create edit'],
  ]),
  ...group('Voucher', [
    ['/contra-vouchers', 'Contra Voucher', ledger, voucher],
    ['/hotel-invoices', 'Hotel Invoice', cost, voucher],
    ['/services', 'Service invoices', cost + ' ' + ledger, voucher],
    ['/incentive-invoices', 'Incentive Invoice', cost, voucher],
    ['/journals', 'Journal Voucher', ledger, voucher],
    ['/payment-vouchers', 'Payment Voucher', ledger, voucher],
    ['/payment-vouchers/supplier', 'Supplier payments', cost + ' travel.ticketing.pay', voucher],
    ['/quotations', 'Quotation', cost, 'create edit print'],
    ['/receive-vouchers', 'Receive Voucher', ledger, voucher],
    ['/tax-invoices', 'Tax Invoice', cost, 'create edit print'],
  ]),
  ...group('Cheque', [
    ['/cheque-deposit', 'Cheque Deposit', ledger, 'create print'],
    ['/cheque-payment', 'Cheque Payment', ledger, 'create print'],
    ['/cheque-receive', 'Cheque Receive', ledger, 'create print'],
  ]),
  ...group('Reports', [
    ['/service-reports', 'Service sales and balances', cost + ' ' + ledger, 'print'],
    ['/general-statement', 'General Statement', ledger, 'print'],
    ['/agent-statement', 'Agent Statement', reports, 'print'],
    ['/balance-sheet', 'Balance Sheet', ledger, 'print'],
    ['/cash-flow', 'Cash Flow', ledger, 'print'],
    ['/cash-book', 'Cash Book', ledger, 'print'],
    ['/cash-customer', 'Cash Customer', reports, 'print'],
    ['/profit-loss', 'Income & Expense', ledger, 'print'],
    ['/receipts-and-payments', 'Receipts and Payments', ledger, 'print'],
    ['/source-statement', 'Source Statement', reports, 'print'],
    ['/posted', 'Posted journals', ledger, 'print'],
    ['/ledger', 'General Ledger', ledger, 'print'],
    ['/trial-balance', 'Trial Balance', ledger, 'print'],
    ['/commission-tax', 'Commission & Tax Statement', reports + ' ' + cost, 'print'],
    ['/ticket-dashboard', 'Ticket reporting', reports, 'print'],
  ]),
  ...group('Finance review', [
    ['/approvals', 'Approvals', 'accounting.journal.approve', 'post'],
    ['/airline-review', 'BSP and airline reconciliation', cost, manage],
    [
      '/bank-review',
      'Bank Reconciliation',
      ledger + ' accounting.account.read',
      'create edit print',
    ],
    [
      '/close-review',
      'Month-end close',
      ledger + ' accounting.financial_year.read accounting.period.read',
      'edit',
    ],
  ]),
  ...group('Master Entry', [
    [
      '/master-entry/branch',
      'Branch Info',
      'platform.branch.read identity.membership.manage identity.role.assign identity.user.read',
    ],
    ['/master-entry/account', 'Account', 'accounting.account.read', form],
    ['/master-entry/agent', 'Agent Management', master, form],
    ['/master-entry/asset', 'Asset Info', ledger, form],
    ['/master-entry/carrier', 'Carriers Info', master, form],
    ['/master-entry/customer', 'Customer Info', master, form],
    [
      '/master-entry/fiscal-year',
      'Fiscal Year',
      'accounting.financial_year.read',
      'create edit print',
    ],
    ['/master-entry/hotel', 'Hotel Info', master, form],
    ['/master-entry/route', 'Route Info', master, form],
    ['/master-entry/sector', 'Sectors Info', master, form],
    ['/master-entry/source', 'Sources Info', master, form],
    ['/master-entry/supplier', 'Supplier Info', master, form],
  ]),
  ...group('User Accessibility', [
    [
      '/user-access/register',
      'Users',
      'identity.role.read identity.invitation.read',
      'create edit cancel',
    ],
    ['/user-access/roles', 'Roles', 'identity.role.read', 'create edit'],
    [
      '/user-access/accessibility',
      'Permissions',
      'identity.user.read identity.role.read identity.permission.read identity.role.assign',
      'edit',
    ],
    ['/user-access/events', 'Events', 'identity.permission.read', manage],
    [
      '/user-access/history',
      'Activity log',
      'identity.role.read identity.user.read identity.role.assign',
    ],
  ]),
  ...group('Settings', [
    ['/settings', 'Overview', company],
    ['/readiness', 'Accounting Setup', 'accounting.configuration.read'],
    ['/settings/currencies', 'Currencies', company + ' accounting.currency.read', manage],
    ['/settings#staff', 'Staff', 'identity.user.read identity.user.invite', manage],
    ['/settings#sign-in', 'Account and sign-in', company, 'edit'],
    ['/settings#approval-rules', 'Approval Rules', 'accounting.configuration.read', 'edit'],
    [
      '/voucher-builder',
      'Voucher management',
      cost + ' ' + ledger + ' accounting.posting_config.manage',
      'create edit',
    ],
    ['/settings#payroll', 'Payroll settings', company, 'edit post'],
    [
      '/settings#refund-posting-policy',
      'Refund posting policy',
      'accounting.configuration.read',
      'edit post',
    ],
    ['/settings#refund-rules', 'Refund rules', company, 'edit post'],
    ['/report-settings', 'Accounting settings', 'accounting.configuration.read', 'edit'],
    ['/settings#myinvois', 'MyInvois', company, 'edit'],
    ['/settings#receipt-pricing', 'Receipt Configuration', 'platform.company.update', 'edit'],
    ['/settings#branding', 'Company Branding & Printing', 'platform.company.update', 'edit'],
    ['/settings#bsplink', 'BSPlink', company, 'edit'],
    ['/settings#sabre', 'Sabre', read],
    ['/settings#client-demo', 'Client walkthrough', company],
  ]),
  ...group('Developer', [
    ['/ticketing/developer-hub', 'Developer Hub', cost + ' travel.ticketing.draft'],
  ]),
];
// Retain internal keys for existing staff policies and linked import records.
const retiredWorkspaceSections = new Set([
  '/ticketing/sabre',
  '/ticketing/developer-hub',
  '/airline-review',
]);
export const accessSections = accessCatalogue.filter(
  (row) => !retiredWorkspaceSections.has(row.path),
);
const index = new Map(accessCatalogue.map((row) => [row.path, row]));
export const accessPolicySchema = z
  .strictObject({
    sections: z.record(z.string(), z.array(z.enum(sectionActions)).max(6)),
    privateFields: z.array(z.enum(privacyKeys)).max(privacyKeys.length),
    scope: z.enum(accessScopes),
    expiresAt: z.iso.datetime().nullable(),
  })
  .superRefine((policy, ctx) => {
    for (const [path, actions] of Object.entries(policy.sections)) {
      const row = index.get(path);
      if (
        !row ||
        !actions.includes('view') ||
        actions.some((action) => !row.actions.includes(action)) ||
        new Set(actions).size !== actions.length
      )
        ctx.addIssue({
          code: 'custom',
          message: 'Unknown section or action',
          path: ['sections', path],
        });
    }
  });
export type AccessPolicy = z.infer<typeof accessPolicySchema>;
export const accessUpdateSchema = z.strictObject({
  version: z.number().int().min(0),
  policy: accessPolicySchema.nullable(),
});
export type AccessUpdate = z.infer<typeof accessUpdateSchema>;
export interface AccessRevision extends AccessUpdate {
  changedAt: string;
  changedBy: string;
  userId: string;
  name: string;
}
export const branchAccessUpdateSchema = z.strictObject({
  userId: z.uuid(),
  version: z.number().int().nonnegative(),
  branchIds: z
    .array(z.uuid().transform((id) => id.toLowerCase()))
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each branch once.'),
});
export type BranchAccessUpdate = z.infer<typeof branchAccessUpdateSchema>;
export interface BranchAccessDirectory {
  branches: { id: string; name: string; code: string; status: string; version: number }[];
  items: {
    userId: string;
    name: string;
    protected: boolean;
    branchIds: string[];
    version: number;
    branchRoleIds: string[];
  }[];
}

export interface BranchView {
  id: string | null;
  companyWide: boolean;
  choices: { id: string; code: string; name: string }[];
}
export interface SectionAccess extends AccessPolicy {
  receiptCollection?: boolean;
  branchKey?: string;
  branchIds?: string[];
  version: number;
}
// Memberships are an upper bound on existing permissions. Staff with no
// assignment history keep their current policy. Revocation never broadens it.
export function limitToBranches(
  policy: SectionAccess | undefined,
  ids: string[] | null | undefined,
): SectionAccess | undefined {
  if (ids === null || ids === undefined) return policy;
  const sections: AccessPolicy['sections'] = {};
  for (const row of accessSections) {
    if (!ids.length && row.path !== '/' && row.path !== '/settings#sign-in') continue;
    if (policy && !sectionAvailable(policy, row.path)) continue;
    const actions = policy ? policy.sections[row.path] : row.actions;
    if (actions) sections[row.path] = [...actions];
  }
  return {
    version: policy?.version ?? 0,
    branchKey: ids.join(',') || 'blocked',
    branchIds: ids,
    sections,
    scope: policy?.scope === 'own' || policy?.scope === 'assigned' ? policy.scope : 'branch',
    expiresAt: policy?.expiresAt ?? null,
    privateFields: policy?.privateFields ?? [...privacyKeys],
    receiptCollection:
      !policy ||
      (['view', 'create', 'post'] as const).every((a) =>
        allowsSection(policy, '/ticketing/new-receipt', a),
      ),
  };
}

export function emptyAccess(): AccessPolicy {
  return { sections: {}, privateFields: [], scope: 'company', expiresAt: null };
}
export function expiredAccess(policy: AccessPolicy, now = Date.now()) {
  return policy.expiresAt !== null && Date.parse(policy.expiresAt) <= now;
}
export const sensitiveSections: Partial<Record<string, PrivacyKey[]>> = {
  '/services': ['margin', 'customerBalance', 'supplierBalance'],
  '/service-reports': ['margin', 'customerBalance', 'supplierBalance'],
  '/profit-loss': ['profit'],
  '/cash-book': ['bankBalance'],
  '/receipts-and-payments': ['bankBalance'],
  '/cash-flow': ['bankBalance'],
  '/balance-sheet': ['bankBalance', 'profit'],
  '/trial-balance': ['bankBalance', 'profit'],
  '/agent-statement': ['customerBalance'],
  '/cash-customer': ['customerBalance'],
  '/source-statement': ['supplierBalance'],
  '/master-entry/supplier': ['supplierBalance'],
  '/payment-vouchers/supplier': ['supplierBalance'],
  '/bank-review': ['bankBalance'],
  '/ledger': ['bankBalance', 'profit'],
  '/general-statement': ['bankBalance', 'profit'],
  '/posted': ['bankBalance', 'profit'],
  '/ticket-dashboard': ['profit', 'customerBalance', 'supplierBalance'],
  '/airline-review': ['supplierBalance'],
  '/ticketing/developer-hub': ['cost', 'margin'],
  '/ticketing/sabre': ['cost'],
};
export function sectionAvailable(policy: AccessPolicy, path: string) {
  const row = index.get(path);
  if (!row || path === '/master-entry/branch') return false;
  if (
    (policy.scope === 'own' || policy.scope === 'assigned') &&
    !['/', '/calendar', '/chat', '/ticketing', '/settings#sign-in'].includes(path) &&
    !(
      policy.scope === 'own' &&
      [
        '/journals',
        '/contra-vouchers',
        '/payment-vouchers',
        '/receive-vouchers',
        '/hotel-invoices',
        '/incentive-invoices',
        '/tax-invoices',
        '/quotations',
      ].includes(path)
    )
  )
    return false;
  if (row.requires.includes('travel.ticketing.cost') && !policy.privateFields.includes('cost'))
    return false;
  if ((sensitiveSections[path] ?? []).some((field) => !policy.privateFields.includes(field)))
    return false;
  return true;
}
export function allowsSection(
  policy: AccessPolicy | undefined,
  path: string,
  action: SectionAction = 'view',
) {
  if (!policy) return true;
  const key = path || '/';
  if (
    key === '/ticketing' &&
    action === 'create' &&
    (!policy.privateFields.includes('cost') || policy.scope === 'assigned')
  )
    return false;
  return (
    !expiredAccess(policy) &&
    sectionAvailable(policy, key) &&
    policy.sections[key]?.includes(action) === true
  );
}
// The New Receipt page submits a confirmed sale. Draft-only imports have a separate path.
export function allowsPage(
  policy: AccessPolicy | undefined,
  section: string,
  action: SectionAction,
) {
  return (
    allowsSection(policy, section, action) &&
    (section !== '/ticketing' || action !== 'create' || allowsSection(policy, section, 'post'))
  );
}
export function accessPath(relative: string, policy?: AccessPolicy): [string, SectionAction] {
  const [main = '', id = ''] = (relative.split('?')[0] ?? '').replace(/^\//, '').split('/');
  const root = '/' + main;
  if (main === 'settings')
    return [id === 'currencies' ? '/settings/currencies' : '/settings', 'view'];
  // Keep existing staff policies valid when Payroll Settings moves to its own page.
  if (main === 'payroll' && id === 'settings') return ['/settings#payroll', 'view'];
  if (main === 'ticketing') {
    // Ticket detail URLs share an ID space. The API checks the stored document kind.
    if (
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) &&
      !allowsSection(policy, root) &&
      allowsSection(policy, '/ticketing/new-receipt')
    )
      return ['/ticketing/new-receipt', 'view'];
    if (id === 'new-sale') return ['/ticketing', 'create'];
    if (id === 'receipt-vouchers' || id === 'new-receipt')
      return ['/ticketing/new-receipt', id === 'new-receipt' ? 'create' : 'view'];
    if (id === 'refund' || (id.startsWith('refund-') && id !== 'refund-compare'))
      return ['/ticketing/refund', id.startsWith('refund-new') ? 'create' : 'view'];
    if (id.startsWith('sabre-') || id.startsWith('iur-')) return ['/ticketing/sabre', 'view'];
    if (id.startsWith('correct-') || id.startsWith('replace-'))
      return ['/payment-vouchers/supplier', 'edit'];
    return [index.has(root + '/' + id) ? root + '/' + id : root, 'view'];
  }
  if (main === 'payment-vouchers' && id.startsWith('supplier'))
    return ['/payment-vouchers/supplier', id === 'supplier-new' ? 'create' : 'view'];
  if (main === 'ticket-parties') return ['/master-entry/agent', 'view'];
  if (main === 'master-entry' || main === 'user-access') return [root + '/' + id, 'view'];
  return [root, id === 'new' ? 'create' : 'view'];
}
