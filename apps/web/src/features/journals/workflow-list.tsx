'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import { ArrowRight, FilePlus2, BookOpenCheck } from 'lucide-react';
import type { JournalWorkflowSummary, LedgerPage } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workflowPath } from '@/entities/workspace';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { accountingDay, exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { Grid } from '@/shared/table';

export function WorkflowList({
  base,
  approvals = false,
  voucher,
}: {
  base: string;
  approvals?: boolean;
  voucher?: 'contra' | 'payment';
}) {
  const { caps } = useCompany();
  const [cursors, setCursors] = useState<string[]>([]);
  const [limit, setLimit] = useState('25');
  const [filter, setFilter] = useState('');
  const search = useDebouncedValue(filter.trim());
  const cursor = cursors.at(-1);
  const data = useCompanyQuery<LedgerPage<JournalWorkflowSummary>>(workflowPath, {
    limit,
    ...(voucher === 'payment' && search && { paymentSearch: search }),
    ...(cursor && { cursor }),
    ...(approvals && { status: 'submitted' }),
    ...(!approvals && { voucherKind: voucher ?? 'journal' }),
  });
  const title = approvals
    ? 'Approvals'
    : voucher === 'contra'
      ? 'Contra Voucher'
      : voucher === 'payment'
        ? 'Payment Voucher'
        : 'Journal Voucher';
  const root = voucher ? '/' + voucher + '-vouchers' : '/journals';
  const detailPath = (item: JournalWorkflowSummary) =>
    base + (item.voucherKind ? '/' + item.voucherKind + '-vouchers/' : '/journals/') + item.id;
  return (
    <div className={approvals ? 'stack approval-journals' : 'stack workflow-register'}>
      {approvals ? (
        <header className="panel-heading">
          <h2>
            <BookOpenCheck size={17} aria-hidden="true" />
            Submitted journals awaiting independent review
          </h2>
        </header>
      ) : voucher === 'payment' ? null : (
        <PageHeading
          title={title}
          subtitle={
            voucher === 'contra'
              ? 'Track internal transfers between cash and bank accounts.'
              : 'Prepare, review and track company journal workflows'
          }
          actions={
            caps.permissions.includes('accounting.journal.create') &&
            (!voucher || caps.permissions.includes('accounting.account.read')) && (
              <Button asChild>
                <WorkspaceLink href={base + root + '/new'}>
                  <FilePlus2 size={16} /> {voucher ? 'New voucher' : 'New journal'}
                </WorkspaceLink>
              </Button>
            )
          }
        />
      )}
      <div className="workflow-tools register-size">
        {voucher === 'payment' && (
          <label>
            Find payment
            <input
              maxLength={100}
              placeholder="Payee, voucher, date or reference"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setCursors([]);
              }}
            />
          </label>
        )}
        <label>
          Rows per page
          <select
            value={limit}
            onChange={(event) => {
              setLimit(event.target.value);
              setCursors([]);
            }}
          >
            {['25', '50', '100'].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        {data.isFetching && <span role="status">Loading records…</span>}
      </div>
      {data.error ? (
        <Failure error={data.error} />
      ) : data.isPending ? (
        <Notice title={voucher ? 'Loading vouchers' : 'Loading journals'} />
      ) : data.data.items.length ? (
        <Panel title={approvals ? 'Submitted journals' : 'Data List'}>
          <Grid
            label={title}
            rows={data.data.items}
            rowId={(item) => item.id}
            columns={[
              {
                key: 'journal',
                label: voucher ? 'Details' : 'Journal',
                render: (item) => (
                  <WorkspaceLink className="text-link" href={detailPath(item)}>
                    {item.description ??
                      (item.kind === 'reverse' ? 'Reversal request' : 'Untitled journal')}
                  </WorkspaceLink>
                ),
              },
              {
                key: 'date',
                label: 'Accounting date',
                render: (item) => (item.accountingDate ? accountingDay(item.accountingDate) : '—'),
              },
              {
                key: approvals ? 'type' : 'number',
                label: approvals ? 'Type' : 'Voucher no.',
                render: (item) =>
                  !approvals ? (
                    (item.journalNumber ?? 'Pending posting')
                  ) : (
                    <TransactionBadge
                      kind={item.voucherKind ?? (item.kind === 'reverse' ? 'reverse' : 'journal')}
                    />
                  ),
              },
              ...(voucher === 'payment'
                ? [
                    {
                      key: 'payee',
                      label: 'Payee',
                      render: (item: JournalWorkflowSummary) => item.payees ?? '—',
                    },
                    {
                      key: 'funds',
                      label: 'Paid from',
                      render: (item: JournalWorkflowSummary) => item.fundingAccounts ?? '—',
                    },
                    {
                      key: 'paid',
                      label: 'Amount',
                      amount: true,
                      render: (item: JournalWorkflowSummary) =>
                        item.paymentTotal ? exact(item.paymentTotal) : '—',
                    },
                  ]
                : []),
              { key: 'status', label: 'Status', render: (item) => <Status value={item.status} /> },
              { key: 'revision', label: 'Revision', render: (item) => item.revision },
              {
                key: 'open',
                label: 'Open',
                render: (item) => (
                  <WorkspaceLink
                    aria-label={voucher ? 'Open voucher' : 'Open journal'}
                    href={detailPath(item)}
                  >
                    <ArrowRight size={16} />
                  </WorkspaceLink>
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
        <Notice
          title={
            approvals
              ? 'No submitted journals on this page'
              : voucher
                ? 'No ' + voucher + ' vouchers yet'
                : 'No journals yet'
          }
        >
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
