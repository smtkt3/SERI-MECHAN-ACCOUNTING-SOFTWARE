'use client';
import { DecimalInput } from '@/shared/decimal-input';
import './daily-entry.css';
import { DateInput } from '@/shared/date-input';
import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';
import { useRouter, useSearchParams } from 'next/navigation';
import { ledgerType, ledgerTypes } from '../receive-money/options';
import { useExpenses } from '../expenses/commitments';
import { matchingBill } from '../expenses/model';
import { distributeReceipt, type ReceivingPart } from '../receive-money/amounts';
import { MoneyPayer, ProofReference, ReceiptTemplates, requestPrint } from '../receive-money/tools';
import WorkspaceLink from '@/shared/workspace-link';

import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import {
  journalDraftLineSchema,
  journalDraftSchema,
  type AccountDto,
  type BankReviewRevision,
  type AccountLedgerReport,
  type ContraAccount,
  type JournalDraft,
  type JournalWorkflowSummary,
  allowsSection,
  type ReceiveVoucherRegister,
  type ReceiveVoucherOptions,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { addFinancialDecimals, parseFinancialDecimal } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { Copy, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useDirectVoucher } from '@/entities/direct-voucher';
import { useCommandVerification } from '@/features/auth/command-verification';
import { ledgerPath, workflowPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { exact, localDay } from '@/shared/format';
import { Grid } from '@/shared/table';
import { Failure, Notice, Panel } from '@/shared/ui';
import { showFormIssues, type FormIssue } from '@/shared/form-validation';
import {
  amountHint,
  useSavedAccountLabels,
  voucherDateIssues,
  VoucherIdentity,
} from './voucher-fields';

import {
  bankLink,
  canPrepareBankVoucher,
  bankPrefill,
  validBankDraft,
  type BankLink,
  type BankPrefill,
} from './bank-voucher';

const blank = { party: '', accountId: '', description: '', amount: '' };
const cashTypes = ['cash_in_hand', 'petty_cash', 'bank_account'];

interface CashProps {
  base: string;
  kind: 'payment' | 'receive';
  expense?: { line: JournalDraft['lines'][number]; funding: string; reference: string };
  workflow?: JournalWorkflowSummary;
  draft?: JournalDraft;
  onSaved?: () => Promise<unknown>;
  onDirty?: (dirty: boolean) => void;
}
export function CashVoucherEditor(props: CashProps) {
  const [posted, last] = useState<{ id: string; number: string }>();
  const params = useSearchParams();
  const link = !props.workflow && !props.expense ? bankLink(params, props.kind) : undefined;
  if (link === null)
    return (
      <Notice
        title="Invalid bank statement link. Reopen the row from Bank Reconciliation."
        tone="error"
      />
    );
  if (link)
    return <LinkedBankVoucher key={JSON.stringify([props.kind, link])} {...props} link={link} />;
  return (
    <>
      {posted && (
        <Notice
          title={props.kind === 'payment' ? 'Payment posted' : 'Receipt posted'}
          tone="success"
        >
          <WorkspaceLink href={props.base + '/' + props.kind + '-vouchers/' + posted.id}>
            {posted.number} · View voucher
          </WorkspaceLink>
        </Notice>
      )}
      <VoucherForm
        {...props}
        key={posted?.id ?? 'initial'}
        afterRepeat={(id, number) => {
          last({ id, number });
        }}
      />
    </>
  );
}
function LinkedBankVoucher({ link, ...props }: CashProps & { link: BankLink }) {
  const { caps, company } = useCompany();
  const permitted = canPrepareBankVoucher(caps, props.kind);
  const query = useCompanyQuery<{ review: BankReviewRevision | null }>(
    'accounting/bank-reconciliations/' + link.bankAccount,
    { statementHash: link.statementHash },
    permitted,
    undefined,
    undefined,
    () => 0,
  );
  if (!permitted)
    return (
      <Notice title="Bank Reconciliation and voucher creation access are required." tone="error" />
    );
  if (query.error) return <Failure error={query.error} retry={() => void query.refetch()} />;
  if (!query.isFetchedAfterMount || query.isPlaceholderData)
    return <Notice title="Checking the saved bank statement…" />;
  const source = bankPrefill(link, query.data?.review, props.kind, company.baseCurrency);
  if (!source)
    return (
      <Notice title="This statement row is no longer eligible for this voucher." tone="warning">
        Check its revision, match, currency, amount and direction in{' '}
        <WorkspaceLink
          className="text-link"
          href={props.base + '/bank-review?accountId=' + link.bankAccount}
        >
          Bank Reconciliation
        </WorkspaceLink>
        .
      </Notice>
    );
  async function verifySource() {
    const latest = await query.refetch({ throwOnError: true });
    const check = bankPrefill(link, latest.data?.review, props.kind, company.baseCurrency);
    return (
      !!check &&
      check.date === source?.date &&
      check.amount === source.amount &&
      check.ledgerVersion === source.ledgerVersion
    );
  }
  return (
    <VoucherForm
      {...props}
      bank={source}
      verifySource={verifySource}
      afterRepeat={() => undefined}
    />
  );
}

function VoucherForm({
  bank,
  verifySource,
  afterRepeat,
  base,
  expense,
  kind,
  workflow,
  draft,
  onSaved,
  onDirty,
}: CashProps & {
  bank?: BankPrefill;
  verifySource?: () => Promise<boolean>;
  afterRepeat: (id: string, number: string) => void;
}) {
  const router = useRouter();
  const { caps, company, scope, generation, timezone, dirty, refreshAfterChange } = useCompany();
  const receiving = kind === 'receive';
  const purpose = useSearchParams().get('receive');
  const paymentMode = useSearchParams().get('pay');
  const unified = !workflow && !expense;
  const bills = useExpenses(!receiving && unified);
  const category = receiving
    ? ledgerTypes[ledgerType(unified ? purpose : null)]
    : {
        label: paymentMode === 'expense' ? 'Expense' : 'General payment',
        classification: unified && paymentMode === 'expense' ? 'expense' : '',
      };
  const [editing, edit] = useState<number>();
  const [proof, setProof] = useState('');
  const [proofBusy, setProofBusy] = useState(false);

  const verification = useCommandVerification();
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
  const [date, setDate] = useState(bank?.date ?? draft?.accountingDate ?? today);
  const backdated = Boolean(date && date < today);
  const form = useRef<HTMLFormElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [funding, setFunding] = useState(
    bank?.funding ??
      expense?.funding ??
      draft?.lines.find((line) => line.direction === cashSide)?.accountId ??
      '',
  );
  const [reference, setReference] = useState(
    bank?.description ?? expense?.reference ?? draft?.description ?? '',
  );
  const canRead = caps.permissions.includes('accounting.ledger.read');
  const options = useCompanyQuery<ReceiveVoucherOptions>(
    workflowPath + '/receive-options',
    {},
    receiving && canRead,
  );
  const [extras, setExtras] = useState<ReceivingPart[]>(
    () =>
      draft?.lines
        .filter((l) => l.direction === cashSide)
        .slice(1)
        .map(({ accountId, amount, description }) => ({
          accountId,
          amount,
          ...(description && { description }),
        })) ?? [],
  );
  function updatePart(i: number, values: Partial<ReceivingPart>) {
    setExtras((rows) => rows.map((row, idx) => (idx === i ? { ...row, ...values } : row)));
    change();
  }
  const [reason, setReason] = useState(draft?.backdateReason ?? '');
  const [lines, setLines] = useState(
    expense ? [expense.line] : (draft?.lines.filter((line) => line.direction === lineSide) ?? []),
  );
  const linkedExpense = !receiving && lines.some((line) => line.description?.startsWith('EXP/'));
  const [entry, setEntry] = useState(
    bank
      ? { party: 'Bank', amount: bank.amount, accountId: '', description: bank.description }
      : blank,
  );
  const pendingLine = Object.values(entry).some((value) => value.trim());
  const pendingAmount = journalDraftLineSchema.shape.amount.safeParse(entry.amount.trim());
  const total = lines.reduce(
    (sum, line) => addFinancialDecimals(sum, line.amount),
    parseFinancialDecimal('0'),
  );
  const runningTotal =
    unified && pendingLine && pendingAmount.success
      ? total
          .minus(editing === undefined ? '0' : (lines[editing]?.amount ?? '0'))
          .plus(pendingAmount.data)
      : total;
  const direct = useDirectVoucher(kind, !workflow, !receiving, runningTotal.toFixed());
  const canSplit = receiving ? options.data?.splitAllowed === true : direct.splitPayments;
  const [lineAccount, setLineAccount] = useState<AccountDto>();
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim());
  const [names, setNames] = useState<Record<string, AccountDto>>({});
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
    Boolean(funding && date) &&
      caps.permissions.includes('accounting.ledger.read') &&
      (!bank ||
        allowsSection(caps.sectionAccess, '/ledger') ||
        allowsSection(caps.sectionAccess, '/general-statement')),
  );
  const eligible =
    lineAccounts.data?.items.filter(
      (account) =>
        (!category.classification || account.classification === category.classification) &&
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
  const lookupError = fundingAccounts.error ?? lineAccounts.error ?? balance.error ?? options.error;
  const bankPending =
    !!bank &&
    (fundingAccounts.isFetching ||
      !fundingAccounts.data?.items.some((item) => item.id === bank.funding) ||
      !selected ||
      lineAccounts.isFetching ||
      Boolean(lineAccounts.error));
  const distribution = distributeReceipt(runningTotal.toFixed(), funding, extras, !receiving);
  function clearEntry() {
    setEntry(blank);
    setLineAccount(undefined);
    setSearch('');
    edit(undefined);
  }
  function assemble(line: JournalDraft['lines'][number]) {
    return editing === undefined
      ? [...lines, line]
      : lines.map((prev, i) => (i === editing ? line : prev));
  }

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
    if (
      (receiving || unified) &&
      ['MYR', 'BDT'].includes(company.baseCurrency) &&
      result.data &&
      parseFinancialDecimal(result.data.amount).decimalPlaces() > 2
    ) {
      issues.push({ field: 'amount', message: 'Enter an amount with up to two decimal places.' });
      return;
    }
    return result.data;
  }

  function addLine() {
    if (busy.current || !form.current) return;
    setIssue('');
    if (lines.length + extras.length >= 249 && editing === undefined) {
      setIssue('A voucher can contain up to 250 lines including cash and bank entries.');
      return;
    }
    const issues: FormIssue[] = [];
    const line = currentLine(issues);
    if (!line || !selected) {
      showFormIssues(form.current, issues);
      return;
    }
    setNames({ ...names, [selected.id]: selected });
    setLines(assemble(line));
    clearEntry();
    change();
  }
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (direct.busy || proofBusy || bankPending) return;
    if (busy.current) return;
    setError(undefined);
    setIssue('');
    const issues = voucherDateIssues(date, backdated, reason);
    if (!funding) issues.push({ field: 'funding', message: 'Choose the cash or bank account.' });
    if (!receiving && !reference.trim())
      issues.push({ field: 'description', message: 'Enter a payment reference.' });
    const pending =
      !lines.length || pendingLine || editing !== undefined ? currentLine(issues) : undefined;
    if (unified && pendingLine && !pending && !issues.length) {
      setIssue('Check the name, account, details and amount.');
      return;
    }
    if (issues.length) {
      showFormIssues(event.currentTarget, issues);
      return;
    }
    if (pendingLine && !unified) {
      setIssue('Add the current line before saving.');
      add.current?.focus();
      return;
    }
    const prepared = unified && pending ? assemble(pending) : lines;
    const sum = prepared.reduce(
      (value, line) => value.plus(line.amount),
      parseFinancialDecimal('0'),
    );
    const memo = [
      category.classification ? category.label : '',
      reference.trim() || 'Receipt from ' + (prepared[0]?.payer ?? 'customer'),
      proof,
      bank?.token,
    ]
      .filter(Boolean)
      .join(' · ');
    if (
      !prepared.length ||
      !sum.gt(0) ||
      prepared.length + extras.length > 249 ||
      memo.length > 500
    ) {
      setIssue('Check the total, line limit and reference length.');
      return;
    }
    const allocation = distributeReceipt(sum.toFixed(), funding, extras, !receiving);
    if (!allocation.parts || (extras.length && !canSplit)) {
      setIssue(
        allocation.issue ?? 'Split funding is unavailable. Refresh to confirm company settings.',
      );
      return;
    }
    const submitter = event.nativeEvent.submitter;
    const intent = submitter?.getAttribute('data-intent');
    const result = journalDraftSchema.safeParse({
      voucherKind: kind,
      accountingDate: date,
      businessDate: date,
      description: memo,
      ...(backdated && { backdateReason: reason }),
      lines: [
        ...prepared,
        ...allocation.parts.map((part) => ({
          ...part,
          direction: cashSide,
          classification: 'asset',
          currency: company.baseCurrency,
        })),
      ],
    });
    if (!result.success) {
      setIssue('Check the voucher date, reference and total amount.');
      return;
    }
    if (bank && !validBankDraft(bank, result.data)) {
      setIssue('The voucher must match the selected statement row. Reopen Bank Reconciliation.');
      return;
    }
    if (!verification.authorize()) return;
    const fingerprint = JSON.stringify([
      workflow?.version,
      direct.active && intent !== 'draft',
      result.data,
    ]);
    if (operation.current?.fingerprint !== fingerprint)
      operation.current = { id: crypto.randomUUID(), fingerprint };
    setSaving(true);
    busy.current = true;
    try {
      if (receiving && unified && canRead && direct.label !== 'Check posting') {
        const recent = await erp<ReceiveVoucherRegister>(
          generation,
          workflowPath + '/receive-register',
          scope,
          {
            receiveTo: funding,
            from: date,
            to: date,
            limit: '100',
            cancelled: 'no',
            search: memo.slice(0, 100),
          },
        );
        const repeats = recent.items.some(
          (row) =>
            row.description === memo && sum.eq(row.amount) && row.currency === company.baseCurrency,
        );
        const sameLines =
          new Set(
            prepared.map((x) =>
              JSON.stringify([
                x.payer,
                x.accountId,
                x.description,
                parseFinancialDecimal(x.amount).toFixed(4),
              ]),
            ),
          ).size < prepared.length;
        if (
          (repeats || sameLines) &&
          !window.confirm(
            repeats
              ? 'A voucher already has this account, date, amount and reference. Record another receipt?'
              : 'This voucher has matching receipt lines. Keep both?',
          )
        )
          return;
      }
      if (!receiving && !workflow && canRead && direct.label !== 'Check posting') {
        if (unified && bills.enabled) {
          const bill = matchingBill(bills.data?.items ?? [], prepared, date);
          if (
            bill &&
            !window.confirm(
              'A matching bill exists in Manage Expenses (' +
                bill.rule.name +
                ', due ' +
                bill.due +
                '). A separate payment can duplicate the expense and will not clear that bill. Continue separately?',
            )
          )
            return;
        }
        const recent = await erp<{ items: JournalWorkflowSummary[] }>(
          generation,
          workflowPath,
          scope,
          { voucherKind: 'payment', paymentSearch: memo.slice(0, 100), limit: '100' },
        );
        if (
          recent.items.some(
            (row) =>
              row.status !== 'cancelled' &&
              row.status !== 'rejected' &&
              row.description === memo &&
              row.accountingDate === date &&
              row.paymentTotal &&
              sum.eq(row.paymentTotal),
          ) &&
          !window.confirm(
            'A payment already has this date, reference and amount. Continue with another payment?',
          )
        )
          return;
        if (
          new Set(
            prepared.map((x) =>
              JSON.stringify([
                x.payee,
                x.accountId,
                x.description,
                parseFinancialDecimal(x.amount).toFixed(4),
              ]),
            ),
          ).size < prepared.length &&
          !window.confirm('This payment has matching lines. Keep both?')
        )
          return;
      }
      if (bank && !(await verifySource?.())) {
        setIssue('The bank review changed. Refresh Bank Reconciliation before continuing.');
        return;
      }
      if (direct.active && intent !== 'draft') {
        const posted = await direct.post({ operationId: operation.current.id, draft: result.data });
        dirty(false);
        setChanged(false);
        if (unified && intent === 'print') requestPrint(base, posted.workflowId);
        if (unified && intent === 'new') {
          afterRepeat(posted.workflowId, posted.journalNumber);
          return;
        }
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
      await refreshAfterChange(workflowPath, false);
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
      onKeyDown={(event) => {
        if (
          unified &&
          event.key === 'Enter' &&
          !event.ctrlKey &&
          !event.metaKey &&
          event.target instanceof HTMLInputElement
        )
          event.preventDefault();
        if (unified && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          if (!saving && !direct.busy) form.current?.requestSubmit();
        }
      }}
      onSubmit={(event) => void save(event)}
    >
      {bank && (
        <Notice title={bank.description + ' · Saved bank statement'}>
          Choose the {receiving ? 'income' : 'expense'} account. The bank, date and amount are
          fixed. After posting, confirm the match in{' '}
          <WorkspaceLink
            className="text-link"
            href={base + '/bank-review?accountId=' + bank.funding}
          >
            Bank Reconciliation
          </WorkspaceLink>
          .
          {fundingAccounts.data &&
            !fundingAccounts.data.items.some((a) => a.id === bank.funding) &&
            ' The bank account is unavailable.'}
        </Notice>
      )}
      <Panel title="Voucher details">
        <VoucherIdentity workflow={workflow} date={date} />
        <fieldset className="panel-body commercial-header" disabled={saving}>
          <label>
            <span className="voucher-required">Entry date</span>
            <DateInput
              type="date"
              name="accountingDate"
              disabled={saving || !!bank}
              value={date}
              required
              onChange={(event) => {
                setDate(event.target.value);
                change();
              }}
            />
          </label>
          <SearchSelect
            label={
              unified
                ? receiving
                  ? 'Receive into'
                  : 'Pay from'
                : receiving
                  ? 'Receive to / debit account'
                  : 'Payment from / credit account'
            }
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
            disabled={saving || !!bank}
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
              maxLength={unified ? 290 : 500}
              value={reference}
              readOnly={!!bank}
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
        {!bank && (canSplit || extras.length > 0) && (
          <div className="money-splits">
            <div className="actions">
              <Button
                type="button"
                variant="outline"
                disabled={
                  saving ||
                  !canSplit ||
                  extras.length + lines.length >= 249 ||
                  extras.length + 1 >= (fundingAccounts.data?.items.length ?? 0)
                }
                onClick={() => {
                  setExtras([...extras, { accountId: '', amount: '' }]);
                  change();
                }}
              >
                <Plus size={14} />
                {extras.length
                  ? receiving
                    ? 'Add receiving account'
                    : 'Add funding account'
                  : 'Split cash and bank'}
              </Button>
              {extras.length > 0 && (
                <strong aria-live="polite">
                  {fundingAccounts.data?.items.find((a) => a.id === funding)?.name ??
                    'First account'}{' '}
                  ·{' '}
                  {distribution.first
                    ? company.baseCurrency + ' ' + exact(distribution.first)
                    : '—'}
                </strong>
              )}
              {extras.length > 0 && (
                <small>Enter the other amounts below. The balance goes to the first account.</small>
              )}
            </div>
            {extras.map((part, i) => (
              <div className="money-part" key={i}>
                <SearchSelect
                  label={(receiving ? 'Receive into ' : 'Pay from ') + String(i + 2)}
                  required
                  placeholder="Choose cash or bank"
                  searchHint="Account code or name"
                  value={part.accountId}
                  disabled={saving || !canSplit}
                  options={(fundingAccounts.data?.items ?? [])
                    .filter(
                      (a) =>
                        a.id === part.accountId ||
                        (a.id !== funding && !extras.some((x) => x.accountId === a.id)),
                    )
                    .map((a) => ({ id: a.id, label: a.code + ' · ' + a.name }))}
                  onSelect={(accountId) => {
                    updatePart(i, { accountId });
                  }}
                />
                <label>
                  Split amount {i + 2}
                  <DecimalInput
                    aria-required="true"
                    className="amount"
                    placeholder="0.00"
                    maxLength={21}
                    disabled={saving || !canSplit}
                    value={part.amount}
                    onChange={(e) => {
                      updatePart(i, { amount: e.target.value.trim() });
                    }}
                  />
                </label>
                <label>
                  Reference {i + 2}
                  <input
                    maxLength={500}
                    placeholder="Optional"
                    disabled={saving || !canSplit}
                    value={part.description ?? ''}
                    onChange={(e) => {
                      updatePart(i, {
                        description: e.target.value.trim() ? e.target.value : undefined,
                      });
                    }}
                  />
                </label>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || !canSplit}
                  aria-label={'Remove split ' + String(i + 2)}
                  onClick={() => {
                    setExtras(extras.filter((_, idx) => i !== idx));
                    change();
                  }}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Panel>
      {lookupError && <Failure error={lookupError} />}
      <Panel title={linesLabel} aside={<span className="muted">{company.baseCurrency}</span>}>
        {linkedExpense ? (
          <p className="panel-body">
            Linked regular expense · Confirm the date and payment account. Only a posted voucher
            counts as paid.
          </p>
        ) : (
          <fieldset className="panel-body commercial-line-entry" disabled={saving}>
            {unified && !bank ? (
              <MoneyPayer
                label={partyLabel}
                value={entry.party}
                update={(party) => {
                  setEntry({ ...entry, party });
                  change();
                }}
              />
            ) : (
              <label>
                <span className="voucher-required">{partyLabel}</span>
                <input
                  name="party"
                  readOnly={!!bank}
                  aria-required="true"
                  maxLength={160}
                  value={entry.party}
                  onChange={(event) => {
                    setEntry({ ...entry, party: event.target.value });
                    change();
                  }}
                />
              </label>
            )}
            <SearchSelect
              label={accountLabel}
              selectedLabel={selected ? selected.code + ' · ' + selected.name : undefined}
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
                readOnly={!!bank}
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
                readOnly={!!bank}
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
            {!bank && (
              <Button ref={add} type="button" onClick={addLine}>
                <Plus size={16} /> {editing === undefined ? 'Add line' : 'Update line'}
              </Button>
            )}
          </fieldset>
        )}
        {editing !== undefined && (
          <Button type="button" variant="ghost" disabled={saving} onClick={clearEntry}>
            Cancel line edit
          </Button>
        )}
        {!lines.length && unified ? null : !lines.length ? (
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
              {
                key: 'details',
                label: detailsLabel,
                render: (line) =>
                  line.description?.startsWith('EXP/') ? reference : (line.description ?? '—'),
              },
              {
                key: 'amount',
                label: amountLabel,
                amount: true,
                render: (line) => exact(line.amount),
              },
              {
                key: 'remove',
                label: unified ? 'Actions' : 'Remove',
                render: (line) => (
                  <div className="money-actions">
                    {unified && (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={saving || editing !== undefined || pendingLine}
                          aria-label={'Edit line ' + String(line.index + 1)}
                          title="Edit line"
                          onClick={() => {
                            const account = names[line.accountId];
                            if (!account) return;
                            setLineAccount(account);
                            setEntry({
                              party: line[partyField] ?? '',
                              accountId: line.accountId,
                              description: line.description ?? '',
                              amount: line.amount,
                            });
                            edit(line.index);
                            change();
                            form.current?.querySelector<HTMLElement>('[name="party"]')?.focus();
                          }}
                        >
                          <Pencil size={15} />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={saving || editing !== undefined || lines.length >= 249}
                          aria-label={'Duplicate line ' + String(line.index + 1)}
                          title="Duplicate line"
                          onClick={() => {
                            const original = lines[line.index];
                            if (original) {
                              setLines([...lines, { ...original }]);
                              change();
                            }
                          }}
                        >
                          <Copy size={15} />
                        </Button>
                      </>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={saving || linkedExpense || editing !== undefined}
                      aria-label={'Remove line ' + String(line.index + 1)}
                      onClick={() => {
                        setLines(lines.filter((_, index) => index !== line.index));
                        change();
                      }}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        )}
        {unified ? (
          <dl className="money-totals" aria-live="polite">
            <div>
              <dt>Lines</dt>
              <dd>{lines.length + (pendingLine && editing === undefined ? 1 : 0)}</dd>
            </div>
            <div>
              <dt>
                {receiving ? 'Receiving now' : 'Paying now'} · {company.baseCurrency}
              </dt>
              <dd data-emphasis>{exact(runningTotal.toFixed())}</dd>
            </div>
            <div>
              <dt>
                {extras.length
                  ? receiving
                    ? 'First account after receipt'
                    : 'First account after payment'
                  : 'Projected account balance'}
              </dt>
              <dd>
                {balance.data && (!extras.length || distribution.first)
                  ? exact(
                      parseFinancialDecimal(balance.data.totals.closing)
                        .plus(
                          parseFinancialDecimal(distribution.first ?? '0').times(
                            receiving ? '1' : '-1',
                          ),
                        )
                        .toFixed(),
                    )
                  : '—'}
              </dd>
            </div>
          </dl>
        ) : (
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
        )}
      </Panel>
      {unified && !bank && (
        <div className="money-extra">
          <ReceiptTemplates
            purpose={category.label}
            funding={funding}
            account={entry.accountId}
            choices={eligible}
            disabled={saving || editing !== undefined}
            onPick={(id, account) => {
              setFunding(id);
              setEntry({ ...entry, accountId: account.id });
              setLineAccount(account);
              change();
            }}
            fundingAccounts={fundingAccounts.data?.items ?? []}
          />
          <ProofReference
            value={proof}
            change={(v) => {
              setProof(v);
              change();
            }}
            busy={setProofBusy}
            disabled={saving}
          />
        </div>
      )}
      {!receiving && direct.routed && (
        <small>Save a draft, then submit it for independent approval.</small>
      )}
      {issue && <Notice title={issue} tone="error" />}
      {verification.dialog}
      {Boolean(error) && <Failure error={error} />}
      <div className="actions contra-actions">
        {unified && !bank && direct.active && direct.label === 'Save & Post' && (
          <>
            <Button
              variant="outline"
              type="submit"
              data-intent="draft"
              disabled={saving || proofBusy}
            >
              Save draft
            </Button>
            <Button
              variant="outline"
              type="submit"
              data-intent="new"
              disabled={saving || proofBusy}
            >
              Save &amp; New
            </Button>
            {allowsSection(
              caps.sectionAccess,
              receiving ? '/receive-vouchers' : '/payment-vouchers',
              'print',
            ) && (
              <Button
                variant="outline"
                type="submit"
                data-intent="print"
                disabled={saving || proofBusy}
              >
                Save &amp; Print
              </Button>
            )}
          </>
        )}
        <Button
          type="submit"
          disabled={
            bankPending || saving || direct.busy || proofBusy || (!!extras.length && !canSplit)
          }
        >
          <Save size={16} /> {saving ? 'Saving…' : direct.label}
        </Button>
      </div>
    </form>
  );
}
