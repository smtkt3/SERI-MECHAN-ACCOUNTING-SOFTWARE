'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { endWorkspaceSession } from '@/shared/end-workspace-session';
import { Failure, Panel } from '@/shared/ui';

export function ClientDemoSetting() {
  const { generation } = useCompany();
  const query = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function start() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await endWorkspaceSession(generation, 'start-client-demo', query);
    } catch (issue) {
      setError(issue);
      setBusy(false);
    }
  }
  return (
    <section id="client-demo">
      <Panel title="Client walkthrough">
        <div className="panel-body stack">
          <p>
            Open a read-only dashboard with sample sales charts, ticket summaries, split payments,
            refunds, and balances. Opening it signs you out of this staff session.
          </p>
          <div className="actions">
            <Button disabled={busy} onClick={() => void start()}>
              {busy ? 'Opening demo dashboard…' : 'Open demo dashboard'}
            </Button>
          </div>
          {error !== undefined && <Failure error={error} />}
        </div>
      </Panel>
    </section>
  );
}
