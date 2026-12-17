'use client';
import { useState } from 'react';
import { confirmWorkspaceNavigation } from '@/shared/dirty-navigation';
import { switchWorkspaceView } from '@/shared/end-workspace-session';
import { changeView } from './actions';

export function RecordsSwitch({ generation }: { generation: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const connected = generation.startsWith('records.');
  async function switchView() {
    if (busy || !confirmWorkspaceNavigation()) return;
    setBusy(true);
    setFailed(false);
    try {
      if (await switchWorkspaceView(() => changeView(generation))) return;
    } catch {
      /* Keep the original view until the session can be revalidated. */
    }
    setBusy(false);
    setFailed(true);
  }
  return (
    <button
      className="bd-view-switch"
      type="button"
      disabled={busy}
      onClick={() => void switchView()}
    >
      {failed
        ? 'Retry switch'
        : busy
          ? 'Switching…'
          : connected
            ? 'UI walkthrough'
            : 'Company records'}
    </button>
  );
}
