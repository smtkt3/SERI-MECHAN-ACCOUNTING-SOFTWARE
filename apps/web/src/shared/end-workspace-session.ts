'use client';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError, session } from '@/shared/api';

let ending = false;

export function isEndingWorkspaceSession() {
  return ending;
}

export async function endWorkspaceSession(
  generation: string,
  action: 'logout' | 'start-client-demo',
  query: QueryClient,
) {
  if (ending) return;
  ending = true;
  try {
    await query.cancelQueries();
    await session(generation, { action });
  } catch (error) {
    ending = false;
    if (error instanceof ApiError && error.status === 401) {
      window.dispatchEvent(new Event('erp-session-lost'));
    }
    throw error;
  }
  query.clear();
  if ('BroadcastChannel' in window) {
    const channel = new BroadcastChannel('erp-session');
    channel.postMessage('changed');
    channel.close();
  }
  window.location.replace(action === 'start-client-demo' ? '/client-demo' : '/sign-in');
}
