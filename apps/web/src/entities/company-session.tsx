'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, erp, type ApiScope } from '@/shared/api';
import { registerWorkspaceDirtyCheck } from '@/shared/dirty-navigation';
import {
  changedReads,
  companyPrefix,
  companyReadKey,
  entitlementKey,
  invalidateResources,
  isMasterChange,
  masterChange,
  permissionKey,
  refreshAuthorization,
  refreshMasterReads,
} from './company-queries';
import type { WorkspaceScope } from './workspace';

type Scoped = WorkspaceScope & {
  dirty: (value: boolean) => void;
  entitlement: string;
  refreshAfterChange: (path: string, posted?: boolean, target?: ApiScope) => Promise<void>;
};
const CompanyContext = createContext<Scoped | null>(null);

export function CompanySession({
  value,
  children,
}: {
  value: WorkspaceScope;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const unsaved = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const channelName = companyPrefix(value).join(':');
  const { profile, generation, scope, company, caps, timezone } = value;
  const workspace = useMemo(
    () => ({ profile, generation, scope, company, caps, timezone }),
    [profile, generation, scope, company, caps, timezone],
  );

  const entitlement = useMemo(() => entitlementKey(caps), [caps]);
  useEffect(() => {
    // Drop inactive snapshots from the previous authorization scope immediately on a rights change.
    client.removeQueries({
      queryKey: companyPrefix(workspace),
      type: 'inactive',
      predicate: ({ queryKey }) => queryKey[8] !== entitlement,
    });
  }, [client, entitlement, workspace]);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const current = new BroadcastChannel('master-changes:' + channelName);
    channel.current = current;
    current.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (isMasterChange(data)) void refreshMasterReads(client, workspace, data);
    };
    return () => {
      channel.current = null;
      current.close();
    };
  }, [channelName, client, workspace]);

  useEffect(() => {
    const unregister = registerWorkspaceDirtyCheck(() => unsaved.current);
    const leave = (event: BeforeUnloadEvent) => {
      if (unsaved.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', leave);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', leave);
    };
  }, []);
  const dirty = useCallback((state: boolean) => {
    unsaved.current = state;
  }, []);
  const refreshAfterChange = useCallback(
    async (path: string, posted = false, target: ApiScope = workspace.scope) => {
      const change = masterChange(path);
      if (change) {
        channel.current?.postMessage(change);
        await refreshMasterReads(client, workspace, change);
      } else {
        await invalidateResources(client, workspace, changedReads(path, posted), target);
      }
      if (['roles', 'users', 'role-assignments'].includes(path.split('/')[0] ?? '')) {
        await refreshAuthorization(client, workspace, target);
      }
    },
    [client, workspace],
  );
  const context = useMemo(
    () => ({ ...workspace, entitlement, dirty, refreshAfterChange }),
    [workspace, entitlement, dirty, refreshAfterChange],
  );
  return <CompanyContext.Provider value={context}>{children}</CompanyContext.Provider>;
}
export function useCompany() {
  const value = useContext(CompanyContext);
  if (!value) throw new Error('Company context is required');
  return value;
}
export function useCompanyQuery<T>(
  path: string,
  parameters: Record<string, string> = {},
  enabled = true,
  refresh?: (data: T | undefined) => number | false,
  readBody?: object,
  freshFor?: (data: T | undefined) => number,
) {
  const workspace = useCompany();
  const client = useQueryClient();
  const { generation, scope } = workspace;
  const reference = [
    'accounting/currencies',
    'accounting/financial-years',
    'travel/ticketing/masters',
    'travel/ticketing/masters/receipt-options',
    'travel/ticketing/lookups',
  ].includes(path);
  const query = useQuery<T>({
    queryKey: companyReadKey(workspace, path, parameters, enabled, readBody, workspace.entitlement),
    queryFn: async ({ signal }) => {
      try {
        return await erp<T>(generation, path, scope, parameters, {
          signal,
          ...(readBody && { method: 'POST', body: readBody }),
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 403) {
          void client.invalidateQueries(
            {
              queryKey: permissionKey(workspace.generation, workspace.profile.id, workspace.scope),
            },
            { cancelRefetch: false },
          );
        }
        throw error;
      }
    },
    enabled,
    ...((path === 'operations/exceptions' || path === 'operations/exceptions/summary') && {
      // A return visit can render the last result while the current user's GET revalidates it.
      gcTime: 30_000,
    }),
    ...(reference && { staleTime: 15_000, gcTime: 30_000 }),
    ...(freshFor && {
      gcTime: 15_000,
      staleTime: (entry: { state: { data: T | undefined } }) => freshFor(entry.state.data),
    }),
    refetchInterval: refresh ? (entry) => refresh(entry.state.data) : false,
  });
  if (query.isRefetchError) return { ...query, data: undefined };
  return query;
}
