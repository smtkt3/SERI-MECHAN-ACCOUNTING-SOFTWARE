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
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, erp, type ApiScope } from '@/shared/api';
import { hasEndedWorkspaceSession } from '@/shared/end-workspace-session';
import { registerWorkspaceDirtyCheck } from '@/shared/dirty-navigation';
import {
  changedReads,
  companyPrefix,
  companyReadKey,
  entitlementKey,
  invalidateResources,
  isMasterChange,
  isReferenceRead,
  masterChange,
  permissionKey,
  postingChange,
  refreshAuthorization,
  refreshMasterReads,
  sameEditorAfterVerification,
} from './company-queries';
import type { WorkspaceScope } from './workspace';
import { allowsSection, type SectionAction } from '@erp/contracts';
import '@/shared/section-access.css';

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
      if (unsaved.current && !hasEndedWorkspaceSession()) event.preventDefault();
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
      const notification = change ?? postingChange(path, posted);
      if (
        notification &&
        target.tenantId === workspace.scope.tenantId &&
        target.companyId === workspace.scope.companyId
      ) {
        channel.current?.postMessage(notification);
      }
      if (change) {
        await refreshMasterReads(client, workspace, change, target);
      } else {
        // A confirmed direct post immediately replaces the editor with its
        // journal. Mark every affected read stale now, without queuing more
        // server actions for the editor we're leaving ahead of navigation.
        const leavingEditor = posted && path === 'accounting/journal-workflows/direct';
        await invalidateResources(
          client,
          workspace,
          changedReads(path, posted),
          target,
          leavingEditor ? 'none' : 'active',
        );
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
export function SectionBoundary({
  section,
  detail,
  children,
}: {
  section: string;
  detail: boolean;
  children: ReactNode;
}) {
  const workspace = useCompany();
  const policy = workspace.caps.sectionAccess;
  const context = useMemo(() => {
    if (!policy) return workspace;
    const can = (a: SectionAction) => allowsSection(policy, section, a);
    const create = can('create'),
      edit = can('edit'),
      post = can('post'),
      cancel = can('cancel');
    const permissions = workspace.caps.permissions.filter((code) => {
      if (
        [
          'accounting.journal.post',
          'accounting.journal.approve',
          'travel.ticketing.approve',
          'travel.ticketing.post',
        ].includes(code)
      )
        return post;
      if (code.endsWith('.export')) return can('print');
      if (code === 'operations.exceptions.scan') return create;
      if (code === 'operations.exceptions.configure') return edit;
      if (code === 'accounting.journal.create')
        return section === '/master-entry/asset' ? create || edit : detail ? edit : create;
      if (code === 'accounting.posting_config.manage' || code === 'accounting.period.manage')
        return edit;
      if (code === 'travel.ticketing.correct') return edit;
      if (code === 'travel.ticketing.collect' && section === '/ticketing')
        return (
          policy.receiptCollection ??
          (allowsSection(policy, '/ticketing/new-receipt', 'create') &&
            (detail || allowsSection(policy, '/ticketing/new-receipt', 'post')))
        );
      if (
        code === 'travel.ticketing.draft' ||
        code === 'travel.ticketing.collect' ||
        code === 'travel.ticketing.pay'
      )
        return detail ? edit : create;
      if (code === 'travel.master.manage' || code === 'accounting.financial_year.manage')
        return create || edit || cancel;
      if (code.endsWith('.create') || code === 'identity.user.invite') return create;
      if (code.endsWith('.update')) return edit;
      if (code.endsWith('.deactivate')) return cancel;
      return true;
    });
    return { ...workspace, caps: { ...workspace.caps, permissions } };
  }, [workspace, policy, section, detail]);
  if (!policy) return children;
  return (
    <CompanyContext.Provider value={context}>
      <div
        style={{ display: 'contents' }}
        className={allowsSection(policy, section, 'print') ? '' : 'access-no-print'}
      >
        {children}
      </div>
    </CompanyContext.Provider>
  );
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
  const query = useQuery<T>({
    queryKey: companyReadKey(workspace, path, parameters, enabled, readBody, workspace.entitlement),
    // Preserve the mounted form only across step-up for the same read. CompanySession
    // remounts for changes of identity, company, permissions or section access.
    ...(workspace.caps.mfaLevel === 'aal2' && {
      placeholderData: (previous, query) =>
        query?.state.status === 'success' &&
        !query.state.isInvalidated &&
        sameEditorAfterVerification(query.queryKey, workspace, path, parameters, enabled, readBody)
          ? keepPreviousData(previous)
          : undefined,
    }),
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
    ...(isReferenceRead(path) && { staleTime: 15_000, gcTime: 30_000 }),
    ...(freshFor && {
      gcTime: 15_000,
      staleTime: (entry: { state: { data: T | undefined } }) => freshFor(entry.state.data),
    }),
    refetchInterval: refresh ? (entry) => refresh(entry.state.data) : false,
  });
  if (query.isRefetchError) return { ...query, data: undefined };
  return query;
}
