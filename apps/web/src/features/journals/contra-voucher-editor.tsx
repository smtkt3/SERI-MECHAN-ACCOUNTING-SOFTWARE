'use client';
import { DecimalInput } from '@/shared/decimal-input';
import './daily-entry.css';
import { DateInput } from '@/shared/date-input';
import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { useRouter } from 'next/navigation';
import WorkspaceLink from '@/shared/workspace-link';

import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import {
  journalDraftLineSchema,
  journalDraftSchema,
  ledgerManagementQuerySchema,
  type LedgerManagementReport,
  type ContraAccount,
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
import { useDirectVoucher } from '@/entities/direct-voucher';
import { useCommandVerification } from '@/features/auth/command-verification';
import { ledgerPath, workflowPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { canPreviewContra, previewContra, transferAmount } from './contra-balances';
import { accountingDay, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { showFormIssues } from '@/shared/form-validation';
import {
  amountHint,
  useSavedAccountLabels,
  voucherDateIssues,
  VoucherIdentity,
} from './voucher-fields';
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

  const verification = useCommandVerification();
  const today = localDay(timezone);
  const [date, setDate] = useState(draft?.accountingDate ?? today);
  const backdated = Boolean(date && date < today);
  const form = useRef<HTMLFormElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const amountErrorId = useId();
  const [amountIssue, setAmountIssue] = useState('');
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
  const labels = {
    ...Object.fromEntries(
      defaultAccounts.data?.items.map((account) => [account.id, account]) ?? [],
    ),
    ...Object.fromEntries(accounts.data?.items.map((account) => [account.id, account]) ?? []),
    ...knownAccounts,
  };
  const savedLabel = useSavedAccountLabels(lines.some((line) => !labels[line.accountId]));
  const choices = accounts.data?.items ?? [];
  const selected = labels[entry.accountId];
  const totals = lines.reduce(
    (sum, line) => ({
      ...sum,
      [line.direction]: addFinancialDecimals(sum[line.direction], line.amount),
    }),
    { debit: parseFinancialDecimal('0'), credit: parseFinancialDecimal('0') },
  );
  const direct = useDirectVoucher('contra', !workflow, true, totals.debit.toFixed());
  const showBalances = canPreviewContra(caps) && workflow?.status !== 'posted';
  const previewQuery = { view: 'cash-book', from: date, to: date, limit: '1' };
  const dateReady = ledgerManagementQuerySchema.safeParse(previewQuery).success;
  const previewNeeded = showBalances && (lines.length > 0 || Boolean(entry.accountId));
  const cashBook = useCompanyQuery<LedgerManagementReport>(
    ledgerPath + '/management',
    previewQuery,
    previewNeeded && dateReady,
    () => 30_000,
    undefined,
    () => 0,
  );
  const posted = direct.label === 'Posted';
  const unresolved = direct.label === 'Check posting';
  const preview =
    previewNeeded &&
    dateReady &&
    !saving &&
    !posted &&
    !unresolved &&
    !cashBook.isError &&
    cashBook.data &&
    !cashBook.isPlaceholderData &&
    !cashBook.isFetching &&
    !cashBook.isPaused
      ? previewContra(cashBook.data, date, company.baseCurrency, lines, entry)
      : undefined;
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

  function checkLine() {
    const debit = entry.debit.trim();
    const credit = entry.credit.trim();
    const hasDebit = Boolean(debit && !/^0(?:\.0{1,4})?$/.test(debit));
    const hasCredit = Boolean(credit && !/^0(?:\.0{1,4})?$/.test(credit));
    setAmountIssue('');
    if (!selected) {
      if (form.current)
        showFormIssues(form.current, [
          { field: 'lineAccount', message: 'Choose a cash or bank account.' },
        ]);
      return;
    }
    if (hasDebit === hasCredit) {
      setAmountIssue('Enter an amount in either Debit or Credit, leaving the other blank.');
      form.current?.querySelector<HTMLInputElement>('input[name="debit"]')?.focus();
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
      if (form.current)
        showFormIssues(form.current, [
          { field: hasDebit ? 'debit' : 'credit', message: amountHint },
        ]);
      return;
    }
    if (
      lines.some((item) => item.accountId === selected.id && item.direction !== line.data.direction)
    ) {
      if (form.current)
        showFormIssues(form.current, [
          {
            field: 'lineAccount',
            message: 'Use different accounts for the debit and credit sides.',
          },
        ]);
      return;
    }
    return line.data;
  }

  function addLine() {
    if (inFlight.current) return;
    setIssue('');
    if (lines.length >= 250) {
      setIssue('A voucher can contain up to 250 lines.');
      return;
    }
    const line = checkLine();
    if (!line || !selected) return;
    setLines([...lines, line]);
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
    form.current?.reset();
    setAmountIssue('');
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
    if (direct.busy) return;
    if (inFlight.current) return;
    setError(undefined);
    setIssue('');
    const issues = voucherDateIssues(date, backdated, backdateReason);
    if (issues.length) {
      showFormIssues(event.currentTarget, issues);
      return;
    }
    if (pendingLine) {
      if (!checkLine()) return;
      setIssue('Add the current line to the voucher before saving.');
      add.current?.focus();
      return;
    }
    if (!lines.length) {
      checkLine();
      return;
    }
    if (!balanced) {
      setIssue('Add balanced debit and credit lines before saving.');
      return;
    }
    const result = journalDraftSchema.safeParse({
      voucherKind: 'contra',
      accountingDate: date,
      businessDate: date,
      description: lines.find((line) => line.description)?.description ?? 'Cash or bank transfer',
      ...(backdated && { backdateReason }),
      lines,
    });
    if (!result.success) {
      setIssue('Check the voucher date and line details.');
      return;
    }
    if (!verification.authorize()) return;
    const fingerprint = JSON.stringify([workflow?.version, result.data]);
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { fingerprint, id: crypto.randomUUID() };
    inFlight.current = true;
    setSaving(true);
    try {
      if (direct.active) {
        const posted = await direct.post({ operationId: operation.current.id, draft: result.data });
        dirty(false);
        setChanged(false);
        router.replace(base + '/contra-vouchers/' + posted.workflowId);
        return;
      }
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
      if (!verification.promptFor(problem)) setError(problem);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <form
      ref={form}
      noValidate
      className="stack journal-daily-entry"
      onSubmit={(event) => void save(event)}
    >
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
        <VoucherIdentity workflow={workflow} date={date} />
        <div className="panel-body contra-header">
          <label>
            <span className="voucher-required">Date</span>
            <DateInput
              name="accountingDate"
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
          {backdated && (
            <label className="contra-reason">
              <span className="voucher-required">Backdate reason</span>
              <input
                name="backdateReason"
                placeholder="At least 10 characters"
                required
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
          <SearchSelect
            label="Account"
            validationField="lineAccount"
            required
            allowClear
            placeholder="Choose account"
            searchHint="Account code or name"
            value={entry.accountId}
            selectedLabel={selected && selected.code + ' · ' + selected.name}
            options={choices.map(({ id, code, name }) => ({ id, label: code + ' · ' + name }))}
            emptyMessage="No eligible accounts found."
            pending={accounts.isFetching || search.trim() !== term}
            disabled={saving}
            onSearch={setSearch}
            onSelect={(id) => {
              const account = labels[id];
              if (account) setKnownAccounts((previous) => ({ ...previous, [account.id]: account }));
              setEntry({ ...entry, accountId: id });
              markChanged();
            }}
          />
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
              name="debit"
              aria-invalid={amountIssue ? true : undefined}
              aria-describedby={amountIssue ? amountErrorId : undefined}
              value={entry.debit}
              onChange={(event) => {
                setAmountIssue('');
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
              name="credit"
              aria-invalid={amountIssue ? true : undefined}
              aria-describedby={amountIssue ? amountErrorId : undefined}
              value={entry.credit}
              onChange={(event) => {
                setAmountIssue('');
                setEntry({ ...entry, credit: event.target.value });
                markChanged();
              }}
            />
          </label>
          <Button ref={add} type="button" onClick={addLine} disabled={!canReadAccounts}>
            <Plus size={16} /> Add line
          </Button>
          {amountIssue && (
            <span className="field-error commercial-wide" role="alert" id={amountErrorId}>
              {amountIssue}
            </span>
          )}
        </fieldset>
        {accounts.error && (
          <div className="panel-body">
            <Failure error={accounts.error} />
          </div>
        )}
        {previewNeeded && (
          <div className="voucher-empty actions" aria-live="polite">
            {posted ? (
              'Transfer posted'
            ) : unresolved ? (
              'Posting status unknown. Check posting before relying on balances.'
            ) : saving ? (
              'Saving transfer…'
            ) : !dateReady ? (
              'Choose a valid voucher date for the balance preview.'
            ) : cashBook.isFetching ? (
              'Checking posted balances…'
            ) : !preview ? (
              'Cash Book balances unavailable. No estimate shown.'
            ) : (
              <>
                <span>
                  <strong>Unposted preview</strong> ·{' '}
                  {backdated ? 'Historical close' : 'Posted balance'} on {accountingDay(date)} ·{' '}
                  {company.baseCurrency}
                </span>
                {entry.accountId && (
                  <span>
                    Before this line <b>{preview.before ?? 'Unavailable'}</b>
                    {preview.after !== undefined && (
                      <>
                        {' '}
                        · After <b>{preview.after}</b>
                      </>
                    )}
                  </span>
                )}
                {(preview.steps.some((step) => !step) ||
                  (!!entry.accountId && !preview.before)) && (
                  <span>Missing balances are shown as unavailable.</span>
                )}
              </>
            )}
            {!posted && !unresolved && dateReady && (
              <Button
                type="button"
                variant="outline"
                disabled={saving || cashBook.isFetching}
                onClick={() => void cashBook.refetch()}
              >
                Refresh balances
              </Button>
            )}
          </div>
        )}
        {!lines.length ? (
          <div className="voucher-empty">Add at least one debit and one credit line.</div>
        ) : (
          <Grid<JournalDraft['lines'][number] & { index: number }>
            label="Transfer lines"
            rows={lines.map((line, index) => ({ ...line, index }))}
            rowId={(line) => String(line.index)}
            columns={[
              {
                key: 'account',
                label: 'Account',
                render: (line) => {
                  const account = labels[line.accountId];
                  return account ? account.code + ' · ' + account.name : savedLabel(line.accountId);
                },
              },
              { key: 'details', label: 'Details', render: (line) => line.description ?? '—' },
              ...(showBalances
                ? [
                    {
                      key: 'before',
                      label: 'Before line',
                      amount: true,
                      render: (line: { index: number }) =>
                        preview?.steps[line.index]?.before ?? '—',
                    },
                  ]
                : []),
              {
                key: 'debit',
                label: 'Debit',
                amount: true,
                render: (line) => (line.direction === 'debit' ? transferAmount(line.amount) : '—'),
              },
              {
                key: 'credit',
                label: 'Credit',
                amount: true,
                render: (line) => (line.direction === 'credit' ? transferAmount(line.amount) : '—'),
              },
              ...(showBalances
                ? [
                    {
                      key: 'after',
                      label: 'After line',
                      amount: true,
                      render: (line: { index: number }) => preview?.steps[line.index]?.after ?? '—',
                    },
                  ]
                : []),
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
        )}
        <dl className="panel-body contra-totals" aria-live="polite">
          <div>
            <dt>Difference</dt>
            <dd className="amount" data-balanced={lines.length ? balanced : undefined}>
              {transferAmount(difference.toFixed())}
            </dd>
          </div>
          <div>
            <dt>Total debit</dt>
            <dd className="amount">{transferAmount(totals.debit.toFixed())}</dd>
          </div>
          <div>
            <dt>Total credit</dt>
            <dd className="amount">{transferAmount(totals.credit.toFixed())}</dd>
          </div>
        </dl>
      </Panel>
      {issue && <Notice title={issue} tone="error" />}
      {verification.dialog}
      {Boolean(error) && <Failure error={error} />}
      {saved && (
        <Notice title="Voucher draft saved · Balances change only after posting" tone="success" />
      )}
      <div className="actions contra-actions">
        <Button type="button" variant="outline" disabled={saving} onClick={startNew}>
          <FilePlus2 size={16} /> New
        </Button>
        <Button type="submit" disabled={saving || direct.busy}>
          <Save size={16} /> {saving ? 'Saving…' : direct.label}
        </Button>
      </div>
    </form>
  );
}
