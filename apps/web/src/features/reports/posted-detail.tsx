'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import { transactionDescription } from '@erp/contracts';
import { DateInput } from '@/shared/date-input';
import { useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';
import { useState } from 'react';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  reversalDraftSchema,
  type AccountDto,
  type JournalApprovalContext,
  type JournalWorkflowSummary,
  type OffsetPaginatedResult,
  type PostedJournal,
  type PostedJournalLine,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workspaceAssuranceSatisfied, ledgerPath, workflowPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { accountingDay, groupedDigits, exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import { Authenticator } from '@/features/auth/authenticator';

interface Detail {
  journal: PostedJournal;
  lines: PostedJournalLine[];
  reversedById?: string | null;
}
export function PostedDetail({ base, id }: { base: string; id: string }) {
  const router = useRouter();
  const { generation, scope, timezone, caps, dirty } = useCompany();
  const item = useCompanyQuery<Detail>(ledgerPath + '/journals/' + id);
  const data = item.data;
  const workflowId =
    data?.journal.sourceModule === 'manual_journal' ? data.journal.sourceDocumentId : undefined;
  const provenance = useCompanyQuery<JournalApprovalContext>(
    workflowPath + '/' + (workflowId ?? '') + '/approval-context',
    {},
    !!workflowId,
  );
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(
    'accounting/accounts',
    { limit: '100' },
    caps.permissions.includes('accounting.account.read'),
  );
  const [open, setOpen] = useState(false);
  const [verify, setVerify] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [date, setDate] = useState(() => localDay(timezone));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [validation, setValidation] = useState('');
  if (item.error) return <Failure error={item.error} />;
  if (!data) return <Notice title="Loading posted journal" />;
  const { journal, lines } = data;
  const supplierSource =
    journal.sourceDocumentType === 'supplier_payment' ||
    journal.sourceDocumentType === 'supplier_correction';
  const showTicketSource =
    journal.sourceModule === 'travel_ticketing' &&
    caps.permissions.includes('travel.ticketing.read') &&
    (supplierSource
      ? caps.permissions.includes('travel.ticketing.cost')
      : ['ticket_sale', 'receipt_voucher', 'receipt_adjustment'].includes(
          journal.sourceDocumentType ?? '',
        ));
  const canReverse =
    journal.sourceDocumentType !== 'receipt_adjustment' &&
    !journal.reversesId &&
    !data.reversedById &&
    caps.permissions.includes('accounting.journal.create') &&
    caps.permissions.includes('accounting.journal.reverse');
  async function reverse() {
    setValidation('');
    setError(undefined);
    const input = reversalDraftSchema.safeParse({ accountingDate: date, reason });
    if (!input.success) {
      setValidation('Enter an accounting date and a reason of at least 10 characters.');
      return;
    }
    setBusy(true);
    try {
      const result = await erp<{ workflow: JournalWorkflowSummary }>(
        generation,
        workflowPath + '/reversals',
        scope,
        {},
        {
          method: 'POST',
          body: { operationId: crypto.randomUUID(), originalJournalId: id, draft: input.data },
        },
      );
      dirty(false);
      router.push(base + '/journals/' + result.workflow.id);
    } catch (issue) {
      setError(issue);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <div className="actions">
        <WorkspaceLink href={base + '/posted'} className="text-link">
          <ArrowLeft size={15} style={{ display: 'inline' }} /> Posted journals
        </WorkspaceLink>
      </div>
      <PageHeading
        title={journal.journalNumber}
        subtitle={transactionDescription(journal)}
        actions={
          <>
            <TransactionBadge kind={journal} />
            <Status value="posted" />
            {canReverse && (
              <Button
                variant="outline"
                onClick={() => {
                  setOpen(!open);
                }}
              >
                <RotateCcw size={16} /> Request reversal
              </Button>
            )}
          </>
        }
      />
      <Panel title="Transaction passport">
        {transactionDescription(journal) !== journal.description && (
          <details>
            <summary>Original journal description</summary>
            {journal.description}
          </details>
        )}
        <dl className="summary-grid">
          {[
            ['Accounting date', accountingDay(journal.accountingDate)],
            ['Business date', accountingDay(journal.businessDate)],
            ['Base currency', journal.baseCurrency],
            ['Source', journal.sourceModule.replaceAll('_', ' ')],
            ['Preparer', provenance.data?.preparer.name ?? '—'],
            ['Independent approver', provenance.data?.approver?.name ?? '—'],
            ['Executor', provenance.data?.executor?.name ?? journal.postedById],
            ['Period reference', journal.periodId],
            ['Journal number', journal.journalNumber],
          ].map(([key, value]) => (
            <div className="summary-cell" key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      {provenance.error && <Failure error={provenance.error} />}
      {showTicketSource && (
        <WorkspaceLink
          className="text-link"
          href={
            base +
            (supplierSource ? '/payment-vouchers/supplier/' : '/ticketing/') +
            journal.sourceDocumentId
          }
        >
          Open source document
        </WorkspaceLink>
      )}
      {workflowId && (
        <WorkspaceLink className="text-link" href={base + '/journals/' + workflowId}>
          Open journal workflow and approval history
        </WorkspaceLink>
      )}
      {journal.reversesId && (
        <WorkspaceLink className="text-link" href={base + '/posted/' + journal.reversesId}>
          Open original journal
        </WorkspaceLink>
      )}
      {data.reversedById && (
        <WorkspaceLink className="text-link" href={base + '/posted/' + data.reversedById}>
          Open reversal journal
        </WorkspaceLink>
      )}
      <Panel
        title="Immutable journal lines"
        aside={<span className="muted">{journal.baseCurrency} base currency</span>}
      >
        <Grid
          label="Posted journal lines"
          rowId={(line) => line.id}
          rows={lines}
          columns={[
            { key: 'line', label: 'Line', render: (line) => line.lineNumber },
            {
              key: 'account',
              label: 'Account',
              render: (line) => {
                const account = accounts.data?.items.find((item) => item.id === line.accountId);
                return account ? account.code + ' · ' + account.name : line.accountId;
              },
            },
            { key: 'narrative', label: 'Description', render: (line) => line.description ?? '—' },
            {
              key: 'original',
              label: 'Transaction amount',
              amount: true,
              render: (line) => line.transactionCurrency + ' ' + exact(line.transactionAmount),
            },
            {
              key: 'fx',
              label: 'Applied FX',
              amount: true,
              render: (line) => (
                <>
                  {groupedDigits(line.appliedRate)}
                  <br />
                  <small>
                    {line.rateSource}
                    {line.rateDate ? ' · ' + accountingDay(line.rateDate) : ''}
                  </small>
                </>
              ),
            },
            {
              key: 'debit',
              label: 'Base debit',
              amount: true,
              render: (line) => exact(line.baseDebit),
            },
            {
              key: 'credit',
              label: 'Base credit',
              amount: true,
              render: (line) => exact(line.baseCredit),
            },
          ]}
        />
      </Panel>
      {open && (
        <Panel title="Full reversal request">
          <form
            className="panel-body stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (!workspaceAssuranceSatisfied(caps) && !confirmed) {
                setVerify(true);
                return;
              }
              void reverse();
            }}
          >
            <Notice title="Historical effects will be reversed">
              The accounting engine resolves the original amounts, historical FX and account
              restrictions.
            </Notice>
            {Boolean(error) && <Failure error={error} />}
            {validation && <Notice title={validation} tone="error" />}
            <label>
              Proposed accounting date
              <DateInput
                required
                type="date"
                value={date}
                onChange={(event) => {
                  setDate(event.target.value);
                  dirty(true);
                }}
              />
            </label>
            <label>
              Reversal reason
              <textarea
                required
                minLength={10}
                maxLength={500}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  dirty(true);
                }}
              />
            </label>
            <div className="actions">
              <Button type="submit" disabled={busy}>
                {workspaceAssuranceSatisfied(caps) || confirmed
                  ? 'Create reversal draft'
                  : 'Verify to request reversal'}
              </Button>
            </div>
          </form>
        </Panel>
      )}
      {verify && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setVerify(false);
          }}
          onVerified={async () => {
            const result = await item.refetch();
            if (!result.error) setConfirmed(true);
          }}
        />
      )}
    </div>
  );
}
