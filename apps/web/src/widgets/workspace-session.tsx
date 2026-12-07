'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkspaceStartup } from '@/entities/workspace';
import { permissionKey } from '@/entities/company-queries';
import { session } from '@/shared/api';
import { isEndingWorkspaceSession } from '@/shared/end-workspace-session';

interface SessionState {
  generation: string;
  synthetic: boolean;
  query: QueryClient;
}
const Context = createContext<SessionState | null>(null);
export function useSessionState() {
  const value = useContext(Context);
  if (!value) throw new Error('No workspace session');
  return value;
}
export function SessionRoot({
  generation,
  synthetic,
  startup,
  children,
}: {
  generation: string;
  synthetic: boolean;
  startup?: WorkspaceStartup;
  children: ReactNode;
}) {
  return (
    <ActiveSession key={generation} generation={generation} synthetic={synthetic} startup={startup}>
      {children}
    </ActiveSession>
  );
}
function ActiveSession({
  generation,
  synthetic,
  startup,
  children,
}: {
  generation: string;
  synthetic: boolean;
  startup?: WorkspaceStartup;
  children: ReactNode;
}) {
  const [query] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0, staleTime: 0 },
        mutations: { retry: false },
      },
    });
    if (startup) {
      client.setQueryData(['profile', generation], startup.profile);
      client.setQueryData(['companies', generation], startup.companies);
      const company = startup.companies.items[0];
      const caps = startup.capabilities;
      if (
        company &&
        caps &&
        caps.activeScope.tenantId === company.tenantId &&
        caps.activeScope.companyId === company.id
      ) {
        client.setQueryData(
          permissionKey(generation, startup.profile.id, {
            tenantId: company.tenantId,
            companyId: company.id,
          }),
          caps,
        );
      }
    }
    return client;
  });
  const [active, setActive] = useState(true);
  useEffect(() => {
    const run = new AbortController();
    function leave() {
      if (isEndingWorkspaceSession()) return;
      setActive(false);
      void query.cancelQueries();
      query.clear();
      window.location.replace(
        '/sign-in?expired=1&returnTo=' + encodeURIComponent(window.location.pathname),
      );
    }
    const check = () => {
      if (isEndingWorkspaceSession() || document.visibilityState === 'hidden') return;
      void session<{ generation: string }>(generation, undefined, run.signal)
        .then((value) => {
          if (value.generation !== generation) leave();
        })
        .catch(() => undefined);
    };
    const channel = 'BroadcastChannel' in window ? new BroadcastChannel('erp-session') : null;
    channel?.addEventListener('message', check);
    window.addEventListener('erp-session-lost', leave);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      run.abort();
      channel?.close();
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('erp-session-lost', leave);
      void query.cancelQueries();
      query.clear();
    };
  }, [generation, query]);
  return active ? (
    <Context.Provider value={{ generation, synthetic, query }}>
      <QueryClientProvider client={query}>{children}</QueryClientProvider>
    </Context.Provider>
  ) : null;
}
