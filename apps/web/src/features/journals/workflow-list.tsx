'use client';
import { useState } from 'react';
import { ArrowRight, FilePlus2 } from 'lucide-react';
import type { JournalWorkflowSummary, LedgerPage } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workflowPath } from '@/entities/workspace';
import { accountingDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { Grid } from '@/shared/table';

export function WorkflowList({ base, approvals = false }: { base: string; approvals?: boolean }) {
  const { caps } = useCompany();
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const data = useCompanyQuery<LedgerPage<JournalWorkflowSummary>>(workflowPath, {
    limit: '25',
    ...(cursor && { cursor }),
    ...(approvals && { status: 'submitted' }),
  });
  const title = approvals ? 'Approvals' : 'Journals';
  return (
    <div className="stack">
      <PageHeading
        title={title}
        subtitle={
          approvals
            ? 'Submitted journals awaiting independent review'
            : 'Prepare, review and track company journal workflows'
        }
        actions={
          !approvals &&
          caps.permissions.includes('accounting.journal.create') && (
            <Button asChild>
              <a href={base + '/journals/new'}>
                <FilePlus2 size={16} /> New journal
              </a>
            </Button>
          )
        }
      />
      {data.error ? (
        <Failure error={data.error} />
      ) : data.isPending ? (
        <Notice title="Loading journals" />
      ) : data.data.items.length ? (
        <Panel title={approvals ? 'Submitted journals' : 'Journal workflows'}>
          <Grid
            label={title}
            rows={data.data.items}
            rowId={(item) => item.id}
            columns={[
              {
                key: 'journal',
                label: 'Journal',
                render: (item) => (
                  <a className="text-link" href={base + '/journals/' + item.id}>
                    {item.description ??
                      (item.kind === 'reverse' ? 'Reversal request' : 'Untitled journal')}
                  </a>
                ),
              },
              {
                key: 'date',
                label: 'Accounting date',
                render: (item) => (item.accountingDate ? accountingDay(item.accountingDate) : '—'),
              },
              {
                key: 'type',
                label: 'Type',
                render: (item) => (item.kind === 'reverse' ? 'Reversal' : 'Manual'),
              },
              { key: 'status', label: 'Status', render: (item) => <Status value={item.status} /> },
              { key: 'revision', label: 'Revision', render: (item) => item.revision },
              {
                key: 'open',
                label: 'Details',
                render: (item) => (
                  <a aria-label="Open journal" href={base + '/journals/' + item.id}>
                    <ArrowRight size={16} />
                  </a>
                ),
              },
            ]}
          />
          <div className="pagination">
            <Button
              variant="outline"
              disabled={!cursor}
              onClick={() => {
                setCursors(cursors.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!data.data.nextCursor}
              onClick={() => {
                if (data.data.nextCursor) setCursors([...cursors, data.data.nextCursor]);
              }}
            >
              Next
            </Button>
          </div>
        </Panel>
      ) : (
        <Notice title={approvals ? 'No submitted journals on this page' : 'No journals yet'}>
          {cursor && (
            <Button
              variant="outline"
              onClick={() => {
                setCursors(cursors.slice(0, -1));
              }}
            >
              Previous
            </Button>
          )}
        </Notice>
      )}
    </div>
  );
}
