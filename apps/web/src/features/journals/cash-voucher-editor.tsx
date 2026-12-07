'use client';
import { DecimalInput } from '@/shared/decimal-input';
import './daily-entry.css';
import { DateInput } from '@/shared/date-input';
import { ReadableChoice } from '@/shared/readable-choice';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';

import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import {
  journalDraftLineSchema,
  journalDraftSchema,
  type AccountDto,
  type AccountLedgerReport,
  type ContraAccount,
  type JournalDraft,
  type JournalWorkflowSummary,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { addFinancialDecimals, parseFinancialDecimal } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { List, Plus, Save, Trash2 } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ledgerPath, workflowPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { VoucherIdentity } from './voucher-fields';

const blank = { party: '', accountId: '', description: '', amount: '' };
const cashTypes = ['cash_in_hand', 'petty_cash', 'bank_account'];

export function CashVoucherEditor({
  base,
  kind,
  workflow,
  draft,
  onSaved,
  onDirty,
}: {
  base: string;
  kind: 'payment' | 'receive';
  workflow?: JournalWorkflowSummary;
  draft?: JournalDraft;
  onSaved?: () => Promise<unknown>;
  onDirty?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const { caps, company, scope, generation, timezone, dirty } = useCompany();
  const receiving = kind === 'receive';
  const title = receiving ? 'Receive Voucher' : 'Payment Voucher';
  const registerPath = base + '/' + kind + '-vouchers';
  const cashSide = receiving ? 'debit' : 'credit';
  const lineSide = receiving ? 'credit' : 'debit';
  const partyField = receiving ? 'payer' : 'payee';
  const partyLabel = receiving ? 'Received from' : 'Payee';
  const accountLabel = receiving ? 'Credit account' : 'Debit account';
  const detailsLabel = receiving ? 'Receipt details' : 'Payment details';
  const amountLabel = receiving ? 'Credit amount' : 'Debit amount';
  const linesLabel = receiving ? 'Receipt lines' : 'Payment lines';
  const today = localDay(timezone);
  const [date, setDate] = useState(draft?.accountingDate ?? today);
  const [funding, setFunding] = useState(
    draft?.lines.find((line) => line.direction === cashSide)?.accountId ?? '',
  );
  const [reference, setReference] = useState(draft?.description ?? '');
  const [reason, setReason] = useState(draft?.backdateReason ?? '');
  const [lines, setLines] = useState(
    draft?.lines.filter((line) => line.direction === lineSide) ?? [],
  );
  const [entry, setEntry] = useState(blank);
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim());
  const [names, setNames] = useState<Record<string, ContraAccount>>({});
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const [issue, setIssue] = useState('');
  const operation = useRef<{ id: string; fingerprint: string }>(null);
  const busy = useRef(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    dirtyRef.current(changed);
    onDirty?.(changed);
    return () => {
      dirtyRef.current(false);
    };
  }, [changed, onDirty]);

  const fundingAccounts = useCompanyQuery<{ items: ContraAccount[] }>(
    workflowPath + '/contra-accounts',
  );
  const lineAccounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>('accounting/accounts', {
    limit: '100',
    isPostingAccount: 'true',
    status: 'active',
    ...(term && { search: term }),
  });
  const balance = useCompanyQuery<AccountLedgerReport>(
    ledgerPath + '/account',
    { accountId: funding, from: date, to: date, limit: '1' },
    Boolean(funding && date) && caps.permissions.includes('accounting.ledger.read'),
  );
  const eligible =
    lineAccounts.data?.items.filter(
      (account) =>
        !account.isControlAccount &&
        !cashTypes.includes(account.accountSubtype ?? '') &&
        (!account.currencyCode || account.currencyCode === company.baseCurrency),
    ) ?? [];
  const selected = eligible.find((account) => account.id === entry.accountId);
  const total = lines.reduce(
    (sum, line) => addFinancialDecimals(sum, line.amount),
    parseFinancialDecimal('0'),
  );
  const lookupError = fundingAccounts.error ?? lineAccounts.error ?? balance.error;

  function change() {
    setChanged(true);
    setIssue('');
  }
  function addLine() {
    if (!selected || !entry.party.trim() || lines.length >= 249) {
      setIssue(
        receiving
          ? 'Choose a credit account and enter who paid. Up to 249 receipt lines are allowed.'
          : 'Choose a debit account and enter the payee. Up to 249 payment lines are allowed.',
      );
      return;
    }
    const line = journalDraftLineSchema.safeParse({
      accountId: selected.id,
      classification: selected.classification,
      direction: lineSide,
      currency: company.baseCurrency,
      [partyField]: entry.party,
      amount: entry.amount.trim(),
      ...(entry.description.trim() && { description: entry.description }),
    });
    if (!line.success) {
      setIssue('Enter a positive ' + lineSide + ' amount within the supported precision.');
      return;
    }
    setNames({ ...names, [selected.id]: selected });
    setLines([...lines, line.data]);
    setEntry(blank);
    setSearch('');
    change();
  }
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    setError(undefined);
    setIssue('');
    if (Object.values(entry).some(Boolean)) {
      setIssue('Add the current line before saving.');
      return;
    }
    if (
      !funding ||
      (!receiving && !reference.trim()) ||
      !lines.length ||
      (date < today && reason.trim().length < 10)
    ) {
      setIssue(
        receiving
          ? 'Choose the receiving account, add receipt lines, and enter a backdate reason when applicable.'
          : 'Choose the funding account, add a reference and payment lines, and enter a backdate reason when applicable.',
      );
      return;
    }
    const result = journalDraftSchema.safeParse({
      voucherKind: kind,
      accountingDate: date,
      businessDate: date,
      description: reference.trim() || 'Receipt from ' + (lines[0]?.payer ?? 'customer'),
      ...(date < today && { backdateReason: reason }),
      lines: [
        ...lines,
        {
          accountId: funding,
          direction: cashSide,
          amount: total.toFixed(),
          classification: 'asset',
          currency: company.baseCurrency,
        },
      ],
    });
    if (!result.success) {
      setIssue('Check the voucher date, reference and total amount.');
      return;
    }
    const fingerprint = JSON.stringify([workflow?.version, result.data]);
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { id: crypto.randomUUID(), fingerprint };
    setSaving(true);
    busy.current = true;
    try {
      const response = await erp<{ workflow: JournalWorkflowSummary }>(
        generation,
        workflow ? workflowPath + '/' + workflow.id + '/draft' : workflowPath,
        scope,
        {},
        {
          method: workflow ? 'PATCH' : 'POST',
          body: {
            operationId: operation.current.id,
            ...(workflow && { expectedVersion: workflow.version }),
            draft: result.data,
          },
        },
      );
      operation.current = null;
      dirty(false);
      setChanged(false);
      if (workflow) await onSaved?.();
      else router.push(registerPath + '/' + response.workflow.id);
    } catch (problem) {
      setError(problem);
    } finally {
      setSaving(false);
      busy.current = false;
    }
  }
  return (
    <form className="stack journal-daily-entry" onSubmit={(event) => void save(event)}>
      {!workflow && (
        <PageHeading
          title={title}
          subtitle={
            receiving
              ? 'Record an incoming cash or bank receipt in the general ledger.'
              : 'Record a cash or bank payment in the company’s ledger.'
          }
          actions={
            <Button asChild variant="outline">
              <WorkspaceLink href={registerPath}>
                <List size={16} /> Data List
              </WorkspaceLink>
            </Button>
          }
        />
      )}
      <Panel title="Voucher details">
        <fieldset className="panel-body commercial-header" disabled={saving}>
          <VoucherIdentity workflow={workflow} date={date} />
          <label>
            Entry date
            <DateInput
              type="date"
              value={date}
              required
              onChange={(event) => {
                setDate(event.target.value);
                change();
              }}
            />
          </label>
          <label>
            {receiving ? 'Receive to / debit account' : 'Payment from / credit account'}
            <ReadableChoice>
              <select
                value={funding}
                onChange={(event) => {
                  setFunding(event.target.value);
                  change();
                }}
              >
                <option value="">Choose cash or bank</option>
                {funding &&
                  !fundingAccounts.data?.items.some((account) => account.id === funding) && (
                    <option value={funding}>Previously selected</option>
                  )}
                {fundingAccounts.data?.items.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} · {account.name}
                  </option>
                ))}
              </select>
            </ReadableChoice>
          </label>
          <label>
            Ledger balance on entry date
            <input
              readOnly
              value={
                balance.data ? company.baseCurrency + ' ' + exact(balance.data.totals.closing) : '—'
              }
            />
          </label>
          <label>
            Reference
            <input
              maxLength={500}
              value={reference}
              onChange={(event) => {
                setReference(event.target.value);
                change();
              }}
            />
          </label>
          {date < today && (
            <label>
              Backdate reason
              <input
                maxLength={500}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  change();
                }}
              />
            </label>
          )}
        </fieldset>
      </Panel>
      {lookupError && <Failure error={lookupError} />}
      <Panel title={linesLabel} aside={<span className="muted">{company.baseCurrency}</span>}>
        <fieldset className="panel-body commercial-line-entry" disabled={saving}>
          <label>
            {partyLabel}
            <input
              maxLength={160}
              value={entry.party}
              onChange={(event) => {
                setEntry({ ...entry, party: event.target.value });
                change();
              }}
            />
          </label>
          <div className="account-input">
            <label>
              {'Search ' + lineSide + ' accounts'}
              <input
                maxLength={100}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            </label>
            <label>
              {accountLabel}
              <ReadableChoice>
                <select
                  value={entry.accountId}
                  onChange={(event) => {
                    setEntry({ ...entry, accountId: event.target.value });
                    change();
                  }}
                >
                  <option value="">Choose account</option>
                  {eligible.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.code} · {account.name}
                    </option>
                  ))}
                </select>
              </ReadableChoice>
            </label>
          </div>
          <label>
            {detailsLabel}
            <input
              maxLength={500}
              value={entry.description}
              onChange={(event) => {
                setEntry({ ...entry, description: event.target.value });
                change();
              }}
            />
          </label>
          <label>
            {amountLabel}
            <DecimalInput
              maxLength={21}
              value={entry.amount}
              onChange={(event) => {
                setEntry({ ...entry, amount: event.target.value });
                change();
              }}
            />
          </label>
          <Button type="button" onClick={addLine}>
            <Plus size={16} /> Add line
          </Button>
        </fieldset>
        <Grid
          label={linesLabel}
          rows={lines.map((line, index) => ({ ...line, index }))}
          rowId={(line) => String(line.index)}
          columns={[
            ...(receiving
              ? [
                  {
                    key: 'sequence',
                    label: 'No.',
                    render: (line: { index: number }) => line.index + 1,
                  },
                ]
              : []),
            { key: 'party', label: partyLabel, render: (line) => line[partyField] ?? '—' },
            {
              key: 'account',
              label: accountLabel,
              render: (line) =>
                names[line.accountId]?.name ??
                eligible.find((account) => account.id === line.accountId)?.name ??
                line.accountId,
            },
            { key: 'details', label: detailsLabel, render: (line) => line.description ?? '—' },
            {
              key: 'amount',
              label: amountLabel,
              amount: true,
              render: (line) => exact(line.amount),
            },
            {
              key: 'remove',
              label: 'Remove',
              render: (line) => (
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  aria-label={'Remove line ' + String(line.index + 1)}
                  onClick={() => {
                    setLines(lines.filter((_, index) => index !== line.index));
                    change();
                  }}
                >
                  <Trash2 size={15} />
                </Button>
              ),
            },
          ]}
        />
        <dl className="panel-body contra-totals" aria-live="polite">
          <div>
            <dt>{receiving ? 'Total credit' : 'Total debit'}</dt>
            <dd className="amount">{exact(total.toFixed())}</dd>
          </div>
          <div>
            <dt>{receiving ? 'Receiving debit' : 'Funding credit'}</dt>
            <dd className="amount">{exact(total.toFixed())}</dd>
          </div>
        </dl>
      </Panel>
      {issue && <Notice title={issue} tone="error" />}
      {Boolean(error) && <Failure error={error} />}
      <div className="actions contra-actions">
        <Button type="submit" disabled={saving}>
          <Save size={16} /> {saving ? 'Saving…' : 'Save draft'}
        </Button>
      </div>
    </form>
  );
}
