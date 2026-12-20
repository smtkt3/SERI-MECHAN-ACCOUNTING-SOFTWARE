'use client';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError, session } from '@/shared/api';

let ending = false;
let ended = false;

export function hasEndedWorkspaceSession() {
  return ended;
}

export function isEndingWorkspaceSession() {
  return ending;
}

// A verified view switch rotates the workspace generation. The old screen's
// in-flight reads may report session loss while the new cookie takes effect.
// Complete one full navigation and let the server revalidate the new session.
export async function switchWorkspaceView(change: () => Promise<boolean>) {
  if (ending) return false;
  ending = true;
  try {
    if (await change()) {
      window.location.replace('/workspace');
      return true;
    }
    ending = false;
    return false;
  } catch (error) {
    ending = false;
    throw error;
  }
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
  // Only suppress the unload prompt once the server confirms the session ended.
  ended = true;
  query.clear();
  if ('BroadcastChannel' in window) {
    const channel = new BroadcastChannel('erp-session');
    channel.postMessage('changed');
    channel.close();
  }
  window.location.replace(action === 'start-client-demo' ? '/client-demo' : '/sign-in');
}
