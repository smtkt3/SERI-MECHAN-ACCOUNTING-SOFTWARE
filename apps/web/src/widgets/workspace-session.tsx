'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorkspaceStartup } from '@/entities/workspace';
import { session } from '@/shared/api';
import { isEndingWorkspaceSession } from '@/shared/end-workspace-session';

interface SessionState {
  generation: string;
  synthetic: boolean;
  expires?: number;
  query: QueryClient;
  startup?: WorkspaceStartup;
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
  expires,
  startup,
  children,
}: {
  generation: string;
  synthetic: boolean;
  expires?: number;
  startup?: WorkspaceStartup;
  children: ReactNode;
}) {
  return (
    <ActiveSession
      key={generation}
      generation={generation}
      synthetic={synthetic}
      expires={expires}
      startup={startup}
    >
      {children}
    </ActiveSession>
  );
}
function ActiveSession({
  generation,
  synthetic,
  expires,
  startup,
  children,
}: {
  generation: string;
  synthetic: boolean;
  expires?: number;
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
    // Restoring a browser tab fires visibilitychange and focus together.
    // Share only the pending check. A sign-in broadcast still forces a
    // fresh check even if this tab was already verifying its session.
    let pending = 0;
    const check = (event: Event) => {
      if (
        isEndingWorkspaceSession() ||
        document.visibilityState === 'hidden' ||
        (pending && event.type !== 'message')
      )
        return;
      pending++;
      void session<{ generation: string }>(generation, undefined, run.signal)
        .then((value) => {
          if (value.generation !== generation) leave();
        })
        .catch(() => undefined)
        .finally(() => {
          pending--;
        });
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
    <Context.Provider value={{ generation, synthetic, query, startup, expires }}>
      <QueryClientProvider client={query}>{children}</QueryClientProvider>
    </Context.Provider>
  ) : null;
}
