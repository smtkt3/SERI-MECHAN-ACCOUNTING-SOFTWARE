'use client';
import { DecimalInput } from '@/shared/decimal-input';
import './daily-entry.css';
import { DateInput } from '@/shared/date-input';
import { SearchSelect } from '@/shared/search-select';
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
import { useDirectVoucher } from '@/entities/direct-voucher';
import { useCommandVerification } from '@/features/auth/command-verification';
import { ledgerPath, workflowPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { showFormIssues, type FormIssue } from '@/shared/form-validation';
import {
  amountHint,
  useSavedAccountLabels,
  voucherDateIssues,
  VoucherIdentity,
} from './voucher-fields';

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
  const direct = useDirectVoucher(kind, !workflow);
  const verification = useCommandVerification();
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
  const backdated = Boolean(date && date < today);
  const form = useRef<HTMLFormElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [funding, setFunding] = useState(
    draft?.lines.find((line) => line.direction === cashSide)?.accountId ?? '',
  );
  const [reference, setReference] = useState(draft?.description ?? '');
  const [reason, setReason] = useState(draft?.backdateReason ?? '');
  const [lines, setLines] = useState(
    draft?.lines.filter((line) => line.direction === lineSide) ?? [],
  );
  const [entry, setEntry] = useState(blank);
  const [lineAccount, setLineAccount] = useState<AccountDto>();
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
  const selected = eligible.find((account) => account.id === entry.accountId) ?? lineAccount;
  const accountById = new Map(
    [...eligible, ...Object.values(names)].map((item) => [item.id, item]),
  );
  const savedLabel = useSavedAccountLabels(
    lines.some((line) => !accountById.has(line.accountId)) ||
      Boolean(
        funding &&
        fundingAccounts.data &&
        !fundingAccounts.data.items.some((item) => item.id === funding),
      ),
  );
  const total = lines.reduce(
    (sum, line) => addFinancialDecimals(sum, line.amount),
    parseFinancialDecimal('0'),
  );
  const lookupError = fundingAccounts.error ?? lineAccounts.error ?? balance.error;

  function change() {
    setChanged(true);
    setIssue('');
  }
  function currentLine(issues: FormIssue[]) {
    if (!entry.party.trim())
      issues.push({ field: 'party', message: receiving ? 'Enter who paid.' : 'Enter the payee.' });
    if (!selected)
      issues.push({ field: 'lineAccount', message: 'Choose a ' + lineSide + ' account.' });
    const result = journalDraftLineSchema.safeParse({
      accountId: selected?.id,
      classification: selected?.classification,
      direction: lineSide,
      currency: company.baseCurrency,
      [partyField]: entry.party,
      amount: entry.amount.trim(),
      ...(entry.description.trim() && { description: entry.description }),
    });
    if (result.error?.issues.some((item) => item.path[0] === 'amount'))
      issues.push({
        field: 'amount',
        message: entry.amount.trim() ? amountHint : 'Enter the ' + lineSide + ' amount.',
      });
    return result.data;
  }

  function addLine() {
    if (busy.current || !form.current) return;
    setIssue('');
    if (lines.length >= 249) {
      setIssue('A voucher can contain up to 249 lines plus the cash or bank entry.');
      return;
    }
    const issues: FormIssue[] = [];
    const line = currentLine(issues);
    if (!line || !selected) {
      showFormIssues(form.current, issues);
      return;
    }
    setNames({ ...names, [selected.id]: selected });
    setLines([...lines, line]);
    setEntry(blank);
    setLineAccount(undefined);
    setSearch('');
    change();
  }
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (direct.busy) return;
    if (busy.current) return;
    setError(undefined);
    setIssue('');
    const issues = voucherDateIssues(date, backdated, reason);
    if (!funding) issues.push({ field: 'funding', message: 'Choose the cash or bank account.' });
    if (!receiving && !reference.trim())
      issues.push({ field: 'description', message: 'Enter a payment reference.' });
    const pendingLine = Object.values(entry).some((value) => value.trim());
    if (!lines.length || pendingLine) currentLine(issues);
    if (issues.length) {
      showFormIssues(event.currentTarget, issues);
      return;
    }
    if (pendingLine) {
      setIssue('Add the current line before saving.');
      add.current?.focus();
      return;
    }
    const result = journalDraftSchema.safeParse({
      voucherKind: kind,
      accountingDate: date,
      businessDate: date,
      description: reference.trim() || 'Receipt from ' + (lines[0]?.payer ?? 'customer'),
      ...(backdated && { backdateReason: reason }),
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
    if (!verification.authorize()) return;
    const fingerprint = JSON.stringify([workflow?.version, result.data]);
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { id: crypto.randomUUID(), fingerprint };
    setSaving(true);
    busy.current = true;
    try {
      if (direct.active) {
        const posted = await direct.post({ operationId: operation.current.id, draft: result.data });
        dirty(false);
        setChanged(false);
        router.replace(registerPath + '/' + posted.workflowId);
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
      dirty(false);
      setChanged(false);
      if (workflow) await onSaved?.();
      else router.push(registerPath + '/' + response.workflow.id);
    } catch (problem) {
      if (!verification.promptFor(problem)) setError(problem);
    } finally {
      setSaving(false);
      busy.current = false;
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
        <VoucherIdentity workflow={workflow} date={date} />
        <fieldset className="panel-body commercial-header" disabled={saving}>
          <label>
            <span className="voucher-required">Entry date</span>
            <DateInput
              type="date"
              name="accountingDate"
              disabled={saving}
              value={date}
              required
              onChange={(event) => {
                setDate(event.target.value);
                change();
              }}
            />
          </label>
          <SearchSelect
            label={receiving ? 'Receive to / debit account' : 'Payment from / credit account'}
            placeholder="Choose cash or bank"
            validationField="funding"
            required
            allowClear
            searchHint="Account code or name"
            value={funding}
            selectedLabel={funding ? savedLabel(funding) : undefined}
            options={(fundingAccounts.data?.items ?? []).map(({ id, code, name }) => ({
              id,
              label: code + ' · ' + name,
            }))}
            pending={fundingAccounts.isFetching}
            disabled={saving}
            onSelect={(id) => {
              setFunding(id);
              change();
            }}
          />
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
            <span className={receiving ? undefined : 'voucher-required'}>Reference</span>
            <input
              name="description"
              required={!receiving}
              placeholder={receiving ? 'Optional' : 'Payment reference'}
              maxLength={500}
              value={reference}
              onChange={(event) => {
                setReference(event.target.value);
                change();
              }}
            />
          </label>
          {backdated && (
            <label className="contra-reason">
              <span className="voucher-required">Backdate reason</span>
              <input
                name="backdateReason"
                required
                placeholder="At least 10 characters"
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
            <span className="voucher-required">{partyLabel}</span>
            <input
              name="party"
              aria-required="true"
              maxLength={160}
              value={entry.party}
              onChange={(event) => {
                setEntry({ ...entry, party: event.target.value });
                change();
              }}
            />
          </label>
          <SearchSelect
            label={accountLabel}
            validationField="lineAccount"
            required
            allowClear
            placeholder="Choose account"
            searchHint="Account code or name"
            value={entry.accountId}
            options={eligible.map(({ id, code, name }) => ({ id, label: code + ' · ' + name }))}
            pending={lineAccounts.isFetching || search.trim() !== term}
            disabled={saving}
            onSearch={setSearch}
            onSelect={(id) => {
              setLineAccount(eligible.find((account) => account.id === id));
              setEntry({ ...entry, accountId: id });
              change();
            }}
          />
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
            <span className="voucher-required">{amountLabel}</span>
            <DecimalInput
              name="amount"
              aria-required="true"
              className="amount"
              placeholder="0.00"
              maxLength={21}
              value={entry.amount}
              onChange={(event) => {
                setEntry({ ...entry, amount: event.target.value });
                change();
              }}
            />
          </label>
          <Button ref={add} type="button" onClick={addLine}>
            <Plus size={16} /> Add line
          </Button>
        </fieldset>
        {!lines.length ? (
          <div className="voucher-empty">
            Add a line to see the {receiving ? 'receipt' : 'payment'} total.
          </div>
        ) : (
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
                render: (line) => {
                  const account = accountById.get(line.accountId);
                  return account ? account.code + ' · ' + account.name : savedLabel(line.accountId);
                },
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
        )}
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
      {verification.dialog}
      {Boolean(error) && <Failure error={error} />}
      <div className="actions contra-actions">
        <Button type="submit" disabled={saving || direct.busy}>
          <Save size={16} /> {saving ? 'Saving…' : direct.label}
        </Button>
      </div>
    </form>
  );
}
