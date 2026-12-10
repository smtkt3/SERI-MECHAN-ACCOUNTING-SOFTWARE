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
    includeAssurance ? caps.mfaLevel : null,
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

const ticketing = 'travel/ticketing/';
const lookups = ticketing + 'lookups';
const accounts = [
  'accounting/accounts',
  'accounting/ledger',
  'accounting/journal-workflows/contra-accounts',
  'accounting/journal-workflows/receive-options',
  lookups,
];
const directoryRehearsal = ticketing + 'masters/routine';
const ticketMasters = [ticketing + 'masters', ticketing + 'parties', lookups];

export type MasterChange = 'accounts' | 'ticketMasters' | 'calendar';
const masterReads = { accounts, ticketMasters, calendar: ['accounting/financial-years'] };
export function isMasterChange(value: unknown): value is MasterChange {
  return value === 'accounts' || value === 'ticketMasters' || value === 'calendar';
}
export function masterChange(path: string): MasterChange | undefined {
  const includes = (family: string) => path === family || path.startsWith(family + '/');
  if (includes('accounting/accounts') || includes(ticketing + 'receiving-accounts'))
    return 'accounts';
  if (includes(ticketing + 'masters') || includes(ticketing + 'parties')) return 'ticketMasters';
  if (includes('accounting/financial-years')) return 'calendar';
  return undefined;
}

export function invalidateResources(
  client: QueryClient,
  workspace: WorkspaceScope,
  families: readonly string[],
  target: ApiScope = workspace.scope,
) {
  const [root, actor, session] = companyPrefix(workspace);
  return client.invalidateQueries({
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
) {
  return invalidateResources(client, workspace, masterReads[change]);
}

export function changedReads(path: string, posted = false): string[] {
  const parts = path.split('/');
  if (parts[0] === 'travel' && parts[1] === 'ticketing') {
    const family = parts.slice(0, 3).join('/');
    const documents = [family, ticketing + 'documents', ticketing + 'sales-register'];
    if (!posted && !path.endsWith('/post')) return documents;
    return [
      ...documents,
      ticketing + 'open-items',
      ticketing + 'supplier-items',
      ticketing + 'collection-sources',
      ticketing + 'statements',
      ticketing + 'reports',
      ticketing + 'cash-customers',
      'accounting/ledger',
    ];
  }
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
