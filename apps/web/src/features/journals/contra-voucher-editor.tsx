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
  type ContraAccount,
  type FinancialYearDto,
  type JournalDraft,
  type JournalWorkflowSummary,
} from '@erp/contracts';
import {
  addFinancialDecimals,
  parseFinancialDecimal,
  subtractFinancialDecimals,
} from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { FilePlus2, List, Plus, Save, Trash2 } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { workflowPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';

const emptyLine = { accountId: '', details: '', debit: '', credit: '' };

export function ContraVoucherEditor({
  base,
  workflow,
  draft,
  onSaved,
  onDirty,
}: {
  base: string;
  workflow?: JournalWorkflowSummary;
  draft?: JournalDraft;
  onSaved?: () => Promise<unknown>;
  onDirty?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const { caps, company, generation, scope, timezone, dirty } = useCompany();
  const today = localDay(timezone);
  const [date, setDate] = useState(draft?.accountingDate ?? today);
  const [backdateReason, setBackdateReason] = useState(draft?.backdateReason ?? '');
  const [lines, setLines] = useState(draft?.lines ?? []);
  const [entry, setEntry] = useState(emptyLine);
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim());
  const [knownAccounts, setKnownAccounts] = useState<Record<string, ContraAccount>>({});
  const [changed, setChanged] = useState(false);
  const [issue, setIssue] = useState('');
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const inFlight = useRef(false);
  const operation = useRef<{ fingerprint: string; id: string }>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const canReadAccounts = caps.permissions.includes('accounting.account.read');
  const accounts = useCompanyQuery<{ items: ContraAccount[] }>(
    workflowPath + '/contra-accounts',
    term ? { search: term } : {},
    canReadAccounts,
  );
  const defaultAccounts = useCompanyQuery<{ items: ContraAccount[] }>(
    workflowPath + '/contra-accounts',
    {},
    canReadAccounts && Boolean(term),
  );
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    caps.permissions.includes('accounting.financial_year.read'),
  );
  const year = years.data?.items.find((item) => item.startDate <= date && date <= item.endDate);
  const labels = {
    ...Object.fromEntries(
      defaultAccounts.data?.items.map((account) => [account.id, account]) ?? [],
    ),
    ...Object.fromEntries(accounts.data?.items.map((account) => [account.id, account]) ?? []),
    ...knownAccounts,
  };
  const choices = accounts.data?.items ?? [];
  const selected = labels[entry.accountId];
  const options =
    selected && !choices.some((item) => item.id === selected.id) ? [selected, ...choices] : choices;
  const totals = lines.reduce(
    (sum, line) => ({
      ...sum,
      [line.direction]: addFinancialDecimals(sum[line.direction], line.amount),
    }),
    { debit: parseFinancialDecimal('0'), credit: parseFinancialDecimal('0') },
  );
  const difference = subtractFinancialDecimals(totals.debit, totals.credit);
  const balanced = lines.length >= 2 && difference.isZero();
  const pendingLine = Boolean(
    entry.accountId || entry.details.trim() || entry.debit || entry.credit,
  );

  useEffect(() => {
    dirtyRef.current(changed);
    onDirty?.(changed);
    return () => {
      dirtyRef.current(false);
    };
  }, [changed, onDirty]);

  function markChanged() {
    setChanged(true);
    setIssue('');
    setSaved(false);
  }

  function addLine() {
    const debit = entry.debit.trim();
    const credit = entry.credit.trim();
    const hasDebit = Boolean(debit && !/^0(?:\.0{1,4})?$/.test(debit));
    const hasCredit = Boolean(credit && !/^0(?:\.0{1,4})?$/.test(credit));
    if (lines.length >= 250) {
      setIssue('A voucher can contain up to 250 lines.');
      return;
    }
    if (!selected) {
      setIssue('Choose a cash or bank account.');
      return;
    }
    if (hasDebit === hasCredit) {
      setIssue('Enter a positive amount in either Debit or Credit.');
      return;
    }
    const line = journalDraftLineSchema.safeParse({
      accountId: selected.id,
      direction: hasDebit ? 'debit' : 'credit',
      amount: hasDebit ? debit : credit,
      currency: company.baseCurrency,
      classification: 'asset',
      ...(entry.details.trim() && { description: entry.details.trim() }),
    });
    if (!line.success) {
      setIssue('Enter a decimal amount with up to four decimal places.');
      return;
    }
    if (
      lines.some((item) => item.accountId === selected.id && item.direction !== line.data.direction)
    ) {
      setIssue('Use different accounts for the debit and credit sides.');
      return;
    }
    setLines([...lines, line.data]);
    setKnownAccounts((previous) => ({ ...previous, [selected.id]: selected }));
    setEntry(emptyLine);
    setSearch('');
    markChanged();
  }

  function startNew() {
    if (changed && !window.confirm('Clear the unsaved voucher?')) return;
    if (workflow) {
      dirty(false);
      router.push(base + '/contra-vouchers/new');
      return;
    }
    setDate(today);
    setLines([]);
    setEntry(emptyLine);
    setSearch('');
    setBackdateReason('');
    setChanged(false);
    setSaved(false);
    setIssue('');
    setError(undefined);
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setError(undefined);
    setIssue('');
    if (pendingLine) {
      setIssue('Add the current line to the voucher before saving.');
      return;
    }
    if (!balanced) {
      setIssue('Add balanced debit and credit lines before saving.');
      return;
    }
    if (date < today && backdateReason.trim().length < 10) {
      setIssue('Enter a reason of at least 10 characters for the earlier accounting date.');
      return;
    }
    const result = journalDraftSchema.safeParse({
      voucherKind: 'contra',
      accountingDate: date,
      businessDate: date,
      description: lines.find((line) => line.description)?.description ?? 'Cash or bank transfer',
      ...(date < today && { backdateReason }),
      lines,
    });
    if (!result.success) {
      setIssue('Check the voucher date and line details.');
      return;
    }
    const fingerprint = JSON.stringify([workflow?.version, result.data]);
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { fingerprint, id: crypto.randomUUID() };
    inFlight.current = true;
    setSaving(true);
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
      setChanged(false);
      dirty(false);
      if (workflow) {
        setSaved(true);
        await onSaved?.();
      } else {
        router.push(base + '/contra-vouchers/' + response.workflow.id + '?saved=1');
      }
    } catch (problem) {
      setError(problem);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <form className="stack journal-daily-entry" onSubmit={(event) => void save(event)}>
      {!workflow && (
        <PageHeading
          title="Contra Voucher"
          subtitle="Record an internal cash or bank transfer in the company’s base currency."
          actions={
            <Button asChild variant="outline">
              <WorkspaceLink href={base + '/contra-vouchers'}>
                <List size={16} /> Data List
              </WorkspaceLink>
            </Button>
          }
        />
      )}
      <Panel title="Voucher details" aside={workflow && <Status value={workflow.status} />}>
        <div className="panel-body contra-header">
          <label>
            Voucher ID
            <input value={workflow?.id ?? 'Assigned on save'} readOnly />
          </label>
          <label>
            Voucher no.
            <input value={workflow?.journalNumber ?? 'Assigned on posting'} readOnly />
          </label>
          <label>
            Date
            <DateInput
              type="date"
              required
              disabled={saving}
              value={date}
              onChange={(event) => {
                setDate(event.target.value);
                markChanged();
              }}
            />
          </label>
          <label>
            Fiscal year
            <input
              readOnly
              value={
                year
                  ? year.code +
                    ' · ' +
                    accountingDay(year.startDate) +
                    ' – ' +
                    accountingDay(year.endDate)
                  : years.data && date
                    ? 'No fiscal year for this date'
                    : 'Resolved from accounting date'
              }
            />
          </label>
          {date < today && (
            <label className="contra-reason">
              Backdate reason
              <input
                value={backdateReason}
                maxLength={500}
                disabled={saving}
                onChange={(event) => {
                  setBackdateReason(event.target.value);
                  markChanged();
                }}
              />
            </label>
          )}
        </div>
      </Panel>
      <Panel title="Transfer lines" aside={<span className="muted">{company.baseCurrency}</span>}>
        <fieldset className="panel-body contra-line-entry" disabled={saving}>
          <legend className="sr-only">Add transfer line</legend>
          <div className="account-input">
            <label>
              Account search
              <input
                maxLength={100}
                placeholder="Search code or name"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            </label>
            <label>
              Account
              <ReadableChoice>
                <select
                  value={entry.accountId}
                  onChange={(event) => {
                    const account = labels[event.target.value];
                    if (account)
                      setKnownAccounts((previous) => ({ ...previous, [account.id]: account }));
                    setEntry({ ...entry, accountId: event.target.value });
                    markChanged();
                  }}
                >
                  <option value="">Choose account</option>
                  {options.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.code} · {account.name}
                    </option>
                  ))}
                </select>
              </ReadableChoice>
            </label>
            {accounts.data && !choices.length && (
              <span className="muted">No eligible accounts found.</span>
            )}
          </div>
          <label>
            Details
            <input
              value={entry.details}
              maxLength={500}
              placeholder="Transfer details"
              onChange={(event) => {
                setEntry({ ...entry, details: event.target.value });
                markChanged();
              }}
            />
          </label>
          <label>
            Debit amount
            <DecimalInput
              className="amount"
              placeholder="0.00"
              maxLength={21}
              value={entry.debit}
              onChange={(event) => {
                setEntry({ ...entry, debit: event.target.value });
                markChanged();
              }}
            />
          </label>
          <label>
            Credit amount
            <DecimalInput
              className="amount"
              placeholder="0.00"
              maxLength={21}
              value={entry.credit}
              onChange={(event) => {
                setEntry({ ...entry, credit: event.target.value });
                markChanged();
              }}
            />
          </label>
          <Button type="button" onClick={addLine} disabled={!canReadAccounts}>
            <Plus size={16} /> Add line
          </Button>
        </fieldset>
        {accounts.error && (
          <div className="panel-body">
            <Failure error={accounts.error} />
          </div>
        )}
        <Grid
          label="Transfer lines"
          rows={lines.map((line, index) => ({ ...line, index }))}
          rowId={(line) => String(line.index)}
          columns={[
            {
              key: 'account',
              label: 'Account',
              render: (line) => {
                const account = labels[line.accountId];
                return account ? account.code + ' · ' + account.name : line.accountId;
              },
            },
            { key: 'details', label: 'Details', render: (line) => line.description ?? '—' },
            {
              key: 'debit',
              label: 'Debit',
              amount: true,
              render: (line) => (line.direction === 'debit' ? exact(line.amount) : '—'),
            },
            {
              key: 'credit',
              label: 'Credit',
              amount: true,
              render: (line) => (line.direction === 'credit' ? exact(line.amount) : '—'),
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
                    setLines(lines.filter((_, index) => line.index !== index));
                    markChanged();
                  }}
                >
                  <Trash2 size={15} />
                </Button>
              ),
            },
          ]}
        />
        {!lines.length && (
          <p className="panel-body muted">Add at least one debit and one credit line.</p>
        )}
        <dl className="panel-body contra-totals" aria-live="polite">
          <div>
            <dt>Difference</dt>
            <dd className="amount">{exact(difference.toFixed())}</dd>
          </div>
          <div>
            <dt>Total debit</dt>
            <dd className="amount">{exact(totals.debit.toFixed())}</dd>
          </div>
          <div>
            <dt>Total credit</dt>
            <dd className="amount">{exact(totals.credit.toFixed())}</dd>
          </div>
        </dl>
      </Panel>
      {issue && <Notice title={issue} tone="error" />}
      {Boolean(error) && <Failure error={error} />}
      {saved && <Notice title="Voucher draft saved" tone="success" />}
      <div className="actions contra-actions">
        <Button type="button" variant="outline" disabled={saving} onClick={startNew}>
          <FilePlus2 size={16} /> New
        </Button>
        <Button type="submit" disabled={saving}>
          <Save size={16} /> {saving ? 'Saving…' : 'Save draft'}
        </Button>
      </div>
    </form>
  );
}
