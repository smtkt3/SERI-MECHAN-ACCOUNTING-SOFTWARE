import type { QueryClient } from '@tanstack/react-query';
import type { Capabilities, WorkspaceScope } from './workspace';
import type { ApiScope } from '@/shared/api';

export function companyPrefix({ profile, generation, scope }: WorkspaceScope) {
  return ['company', profile.id, generation, scope.tenantId, scope.companyId] as const;
}

export function permissionKey(
  generation: string,
  actorId: string | undefined,
  scope: ApiScope | undefined,
) {
  return ['permissions', generation, actorId, scope] as const;
}

export function entitlementKey(caps: Capabilities, includeAssurance = true) {
  return JSON.stringify([
    caps.activeScope.scopeLevel,
    caps.activeScope.tenantId,
    caps.activeScope.companyId,
    caps.activeScope.branchId,
    caps.branchView?.id ?? null,
    includeAssurance ? caps.mfaLevel : null,
    includeAssurance ? caps.authenticator?.version : null,
    caps.sectionAccess?.version ?? null,
    caps.sectionAccess?.branchKey ?? null,
    caps.sectionAccess?.expiresAt ?? null,
    [...caps.roles].sort(),
    [...caps.permissions].sort(),
  ]);
}

export function companyReadKey(
  workspace: WorkspaceScope,
  path: string,
  parameters: Record<string, string>,
  enabled: boolean,
  body?: object,
  entitlement = entitlementKey(workspace.caps),
) {
  return [
    ...companyPrefix(workspace),
    path,
    parameters,
    body ?? null,
    entitlement,
    enabled,
  ] as const;
}

// Keep an open editor mounted while its verified read refreshes. A change to anything
// besides assurance (including authenticator policy version) is a different read.
export function sameEditorAfterVerification(
  previous: readonly unknown[],
  workspace: WorkspaceScope,
  path: string,
  parameters: Record<string, string>,
  enabled: boolean,
  body?: object,
) {
  if (!enabled || workspace.caps.mfaLevel !== 'aal2') return false;
  const detail =
    /^(?:travel\/ticketing\/(?:documents|refunds|vouchers)|accounting\/journal-workflows|operations\/exceptions)\/[a-f0-9-]{36}$/i;
  if (
    !detail.test(path) &&
    path !== 'operations/exceptions/policy' &&
    !(
      path === 'accounting/service-vouchers' &&
      (parameters.view === 'setup' || parameters.view === 'detail')
    )
  )
    return false;
  const before = entitlementKey({ ...workspace.caps, mfaLevel: 'aal1' });
  return (
    JSON.stringify(previous) ===
    JSON.stringify(companyReadKey(workspace, path, parameters, true, body, before))
  );
}

const ticketingRoot = 'travel/ticketing';
const ticketing = ticketingRoot + '/';
const lookups = ticketing + 'lookups';
// Ticket lookups include current party balances and available credit. Allow simultaneous
// observers to share an in-flight query, but never give those balances a freshness window.
const referenceReads = new Set([
  'accounting/currencies',
  'accounting/financial-years',
  ticketing + 'masters',
  ticketing + 'masters/receipt-options',
]);
export function isReferenceRead(path: string) {
  return referenceReads.has(path);
}

const accounts = [
  'accounting/accounts',
  'operations/calendar/accounts',
  'accounting/journal-workflows/contra-accounts',
  'accounting/journal-workflows/receive-options',
  lookups,
];
const directoryRehearsal = ticketing + 'masters/routine';
const cashCustomers = ticketing + 'cash-customers';
const ticketMasters = [
  ticketing + 'masters',
  ticketing + 'parties',
  cashCustomers,
  lookups,
  ticketing + 'party-transfers',
  'accounting/accounts',
];

const documents = [
  ticketing + 'documents',
  ticketing + 'sales-register',
  ticketing + 'party-transfers',
  ticketing + 'receipt-controls',
  ticketing + 'receipt-losses',
  ticketing + 'credits',
  cashCustomers,
];
const calendarBalances = ['operations/calendar', 'business/expenses', 'business/controls'];
const masterReads = {
  services: [
    'accounting/service-vouchers',
    'accounting/payment-approvals',
    'accounting/journal-workflows',
    'accounting/ledger',
    'operations/calendar',
  ],
  accounts,
  chartOfAccounts: [...accounts, 'accounting/ledger'],
  ticketMasters,
  calendar: ['accounting/financial-years'],
  calendarBalances,
  voucherPosting: [
    'business/payroll',
    'accounting/journal-workflows',
    'accounting/ledger',
    'accounting/accounts',
    ticketing + 'vouchers',
    ticketing + 'reports',
    ticketing + 'statements',
    ...calendarBalances,
  ],
  currencies: ['accounting/currencies'],
  ticketPosting: [
    'business/payroll',
    ...documents,
    ticketing + 'compare',
    ticketing + 'refunds',
    ticketing + 'collection-source',
    lookups,
    ticketing + 'parties',
    ticketing + 'open-items',
    ticketing + 'supplier-items',
    ticketing + 'collection-sources',
    'accounting/accounts',
    'accounting/journal-workflows',
    ticketing + 'vouchers',
    ticketing + 'statements',
    ticketing + 'reports',
    'accounting/ledger',
    ...calendarBalances,
  ],
  exchangeRates: ['accounting/exchange-rates'],
};
export type MasterChange = keyof typeof masterReads;

export function postingChange(path: string, posted = false) {
  if (path === ticketing + 'party-transfers' || path === ticketing + 'credits')
    return 'ticketPosting';
  if (!posted && !path.endsWith('/post')) return undefined;
  if (
    path === 'accounting/journal-workflows/direct' ||
    path === 'business/payroll' ||
    path.startsWith('business/payroll/')
  )
    return 'voucherPosting';
  return path === ticketingRoot || path.startsWith(ticketing)
    ? 'ticketPosting'
    : 'calendarBalances';
}

export function isMasterChange(value: unknown): value is MasterChange {
  return Object.hasOwn(masterReads, typeof value === 'string' ? value : '');
}
export function masterChange(path: string): MasterChange | undefined {
  const includes = (family: string) => path === family || path.startsWith(family + '/');
  if (includes('accounting/service-vouchers') || includes('accounting/payment-approvals'))
    return 'services';
  if (includes('accounting/accounts')) return 'chartOfAccounts';
  if (includes(ticketing + 'receiving-accounts')) return 'accounts';
  if (includes(ticketing + 'masters') || includes(ticketing + 'parties')) return 'ticketMasters';
  if (includes('accounting/financial-years')) return 'calendar';
  if (includes('accounting/currencies')) return 'currencies';
  if (includes('accounting/exchange-rates')) return 'exchangeRates';
  return undefined;
}

export function invalidateResources(
  client: QueryClient,
  workspace: WorkspaceScope,
  families: readonly string[],
  target: ApiScope = workspace.scope,
  refetchType: 'active' | 'none' = 'active',
) {
  const [root, actor, session] = companyPrefix(workspace);
  return client.invalidateQueries({
    refetchType,
    queryKey: [
      root,
      actor,
      session,
      target.tenantId,
      ...(target.companyId ? [target.companyId] : []),
    ],
    predicate: ({ queryKey }) => {
      const path = queryKey[5];
      return (
        typeof path === 'string' &&
        // Directory edits do not activate or expire the owner-controlled rehearsal.
        path !== directoryRehearsal &&
        families.some((family) => path === family || path.startsWith(family + '/'))
      );
    },
  });
}

export function refreshMasterReads(
  client: QueryClient,
  workspace: WorkspaceScope,
  change: MasterChange,
  target: ApiScope = workspace.scope,
) {
  return invalidateResources(client, workspace, masterReads[change], target);
}

export function changedReads(path: string, posted = false): string[] {
  if (path.startsWith('business/controls') || path.startsWith('assets/register'))
    return ['business/controls', 'operations/calendar', 'assets/register'];
  if (path.startsWith('business/expenses')) return ['business/expenses', 'operations/calendar'];
  if (path.startsWith('accounting/journal-workflows') && !posted && !postingChange(path, posted))
    return ['accounting/journal-workflows', ...calendarBalances];
  const parts = path.split('/');
  const posting = postingChange(path, posted);
  if (path.startsWith(ticketing) || (path === ticketingRoot && posting === 'ticketPosting')) {
    const family = parts.slice(0, 3).join('/');
    return [...new Set([family, ...(posting ? masterReads[posting] : documents)])];
  }
  if (posting) return [parts.slice(0, 2).join('/'), ...masterReads[posting]];
  if (parts[0] === 'branches')
    return ['users', 'me', 'travel/ticketing/lookups', 'security-audit-events'];
  if (parts[0] === 'role-assignments') return ['users', 'roles', 'security-audit-events'];
  const area = parts[0] ?? '';
  if (['roles', 'users', 'workspace-events', 'invitations'].includes(area)) {
    return [area, 'security-audit-events', ...(area === 'roles' ? ['users'] : [])];
  }
  return [parts.slice(0, 2).join('/')];
}

export function refreshAuthorization(
  client: QueryClient,
  workspace: WorkspaceScope,
  target: ApiScope,
) {
  return client.invalidateQueries({
    queryKey: ['permissions', workspace.generation, workspace.profile.id],
    predicate: ({ queryKey }) => {
      const scope = queryKey[3] as ApiScope | undefined;
      return (
        scope?.tenantId === target.tenantId &&
        (!target.companyId || scope.companyId === target.companyId)
      );
    },
  });
}
