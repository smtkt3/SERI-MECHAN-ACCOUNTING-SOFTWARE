'use client';

import { unmatchedSchemaMessage } from '@/shared/form-validation';
import { useSearchParams } from 'next/navigation';
import { DateInput } from '@/shared/date-input';

import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';

import {
  recordChequeSchema,
  type AccountDto,
  type AccountLedgerReport,
  type ChequeKind,
  type ChequeRecord,
  type ChequeRegister,
  type ChequeRegisterQuery,
  type FinancialYearDto,
  type OffsetPaginatedResult,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { Banknote, ClipboardList, List, Plus, Printer, Save, Search } from 'lucide-react';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useCommandVerification } from '@/features/auth/command-verification';
import { ledgerPath } from '@/entities/workspace';
import { ApiError, erp } from '@/shared/api';
import { ChequePrint } from './cheque-print';
import { canPrintCheque, canRecordCheque, chequeMoney } from './cheque-actions';
import { ChequeEvents, ChequeStatus } from './cheque-events';
import { accountingDay, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import './cheque-workspace.css';

const path = 'finance/cheques';
const titles = { deposit: 'Cheque Deposit', payment: 'Cheque Payment', receive: 'Cheque Receive' };
const blankFilters = { search: '', from: '', to: '' };
const blank = (today: string) => ({
  entryDate: today,
  chequeDate: today,
  chequeNumber: '',
  bankName: '',
  amount: '',
  cashCheque: false,
  creditAccountId: '',
  debitAccountId: '',
  voucherReference: '',
  note: '',
});

function useRegister(query: ChequeRegisterQuery, enabled: boolean) {
  return useCompanyQuery<ChequeRegister>(path + '/search', {}, enabled, undefined, query);
}

export function ChequeWorkspace({
  kind,
  synthetic = false,
}: {
  kind: ChequeKind;
  synthetic?: boolean;
}) {
  const { caps } = useCompany();
  const canRecord = canRecordCheque(caps, kind);
  const receiveView = useSearchParams().get('receive');
  const payView = useSearchParams().get('pay');
  const inHistory =
    useSearchParams().get('history') === '1' ||
    (kind === 'receive' && receiveView === 'history') ||
    (kind === 'payment' && payView === 'history');
  const [showList, setShowList] = useState(!canRecord || inHistory);
  const [record, setRecord] = useState<ChequeRecord>();
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [edited, setEdited] = useState(false);

  function open(next?: ChequeRecord) {
    if (edited && !window.confirm('Discard the unsaved cheque entry?')) return;
    setEdited(false);
    setRecord(next);
    setFormKey((value) => value + 1);
    setShowList(false);
  }

  return (
    <div className="cheque-workspace">
      <PageHeading
        title={titles[kind]}
        icon={<Banknote size={22} />}
        actions={
          <>
            {canRecord && (
              <Button
                type="button"
                onClick={() => {
                  open();
                }}
                disabled={busy}
              >
                <Plus size={15} /> {kind === 'deposit' ? 'New deposit' : 'New cheque'}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              aria-pressed={showList}
              onClick={() => {
                setShowList(!showList);
              }}
              disabled={busy || (!canRecord && !record)}
            >
              <List size={15} /> Data List
            </Button>
          </>
        }
      />
      <div hidden={showList}>
        {(canRecord || record) && (
          <ChequeForm
            key={formKey}
            kind={kind}
            record={record}
            onSaved={setRecord}
            onBusy={setBusy}
            onEdited={setEdited}
          />
        )}
      </div>
      <div hidden={!showList}>
        <ChequeDataList synthetic={synthetic} kind={kind} onSelect={open} active={showList} />
      </div>
    </div>
  );
}

function ChequeForm({
  kind,
  record,
  onSaved,
  onBusy,
  onEdited,
}: {
  kind: ChequeKind;
  record?: ChequeRecord;
  onSaved: (record: ChequeRecord) => void;
  onBusy: (busy: boolean) => void;
  onEdited: (edited: boolean) => void;
}) {
  const { caps, company, generation, scope, timezone, dirty, refreshAfterChange } = useCompany();
  const verification = useCommandVerification();
  const [fields, setFields] = useState(() => blank(localDay(timezone)));
  const [selectedYear, setSelectedYear] = useState('');
  const [accountSearch, setAccountSearch] = useState('');
  const [accountLabels, setAccountLabels] = useState<Record<string, string>>({});
  const [sourceSearch, setSourceSearch] = useState('');
  const [source, setSource] = useState<ChequeRecord>();
  const accountQuery = useDebouncedValue(accountSearch.trim());
  const sourceQuery = useDebouncedValue(sourceSearch.trim());
  const [error, setError] = useState<unknown>();
  const [issue, setIssue] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedHere, setSavedHere] = useState(false);
  const pending = useRef<{ body: string; id: string }>(null);
  const busy = useRef(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(
    () => () => {
      dirtyRef.current(false);
    },
    [],
  );

  const deposit = kind === 'deposit';
  const payment = kind === 'payment';
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    !record && caps.permissions.includes('accounting.financial_year.read'),
  );
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>(
    'accounting/accounts',
    {
      limit: '100',
      isPostingAccount: 'true',
      status: 'active',
      ...(accountQuery && { search: accountQuery }),
    },
    !record && caps.permissions.includes('accounting.account.read'),
  );
  const sources = useRegister(
    {
      kind: 'receive',
      eligible: true,
      ...(sourceQuery && { search: sourceQuery }),
    },
    deposit && !record,
  );
  const balance = useCompanyQuery<AccountLedgerReport>(
    ledgerPath + '/account',
    { accountId: fields.creditAccountId, from: fields.entryDate, to: fields.entryDate, limit: '1' },
    payment && !record && Boolean(fields.creditAccountId && fields.entryDate),
  );
  const yearChoices =
    years.data?.items.filter(
      (year) => year.startDate <= fields.entryDate && fields.entryDate <= year.endDate,
    ) ?? [];
  const yearId = yearChoices.find(({ id }) => id === selectedYear)?.id ?? yearChoices[0]?.id ?? '';
  const eligible =
    accounts.data?.items.filter(
      (account) =>
        (!account.currencyCode || account.currencyCode === company.baseCurrency) &&
        (!account.effectiveFrom || account.effectiveFrom <= fields.entryDate) &&
        (!account.effectiveTo || account.effectiveTo >= fields.entryDate),
    ) ?? [];
  const banks = eligible.filter(
    (account) => account.accountSubtype === 'bank_account' && !account.isControlAccount,
  );
  const lookupError = years.error ?? accounts.error ?? sources.error ?? balance.error;
  const canLoadForm =
    caps.permissions.includes('accounting.financial_year.read') &&
    caps.permissions.includes('accounting.account.read');
  const instrument = record ?? source ?? fields;

  function change() {
    dirty(true);
    onEdited(true);
    setIssue('');
    setError(undefined);
  }

  function field<K extends keyof typeof fields>(key: K, value: (typeof fields)[K]) {
    setFields((previous) => ({ ...previous, [key]: value }));
    change();
  }

  function accountInput(side: 'credit' | 'debit', label: string, choices: AccountDto[]) {
    const key = side === 'credit' ? 'creditAccountId' : 'debitAccountId';
    const id = fields[key];
    const name =
      side === 'credit' ? (record ?? source)?.creditAccountName : record?.debitAccountName;
    if (record || (deposit && side === 'credit')) {
      return (
        <label>
          {label}
          <input readOnly value={name ?? ''} />
        </label>
      );
    }
    return (
      <SearchSelect
        label={label}
        required
        value={id}
        selectedLabel={accountLabels[id]}
        placeholder="Select an account"
        searchHint="Account code or name"
        validationField={key}
        disabled={saving}
        pending={accounts.isFetching || accountSearch.trim() !== accountQuery}
        options={choices.map(({ id, code, name }) => ({ id, label: code + ' · ' + name }))}
        onSearch={setAccountSearch}
        onSelect={(value) => {
          const account = choices.find((item) => item.id === value);
          if (account)
            setAccountLabels((previous) => ({
              ...previous,
              [value]: account.code + ' · ' + account.name,
            }));
          field(key, value);
        }}
      />
    );
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || record) return;
    const header = {
      kind,
      entryDate: fields.entryDate,
      financialYearId: yearId,
      note: fields.note,
    };
    const cheque = {
      chequeNumber: fields.chequeNumber,
      chequeDate: fields.chequeDate,
      amount: fields.amount,
      cashCheque: fields.cashCheque,
      creditAccountId: fields.creditAccountId,
    };
    const payload = deposit
      ? { ...header, receivedChequeId: source?.id, debitAccountId: fields.debitAccountId }
      : payment
        ? {
            ...header,
            ...cheque,
            debitAccountId: fields.debitAccountId,
            voucherReference: fields.voucherReference,
          }
        : { ...header, ...cheque, bankName: fields.bankName };
    const body = JSON.stringify(payload);
    if (pending.current?.body !== body) pending.current = { body, id: crypto.randomUUID() };
    const input = recordChequeSchema.safeParse({ ...payload, operationId: pending.current.id });
    if (!input.success) {
      const first = input.error.issues[0];
      setIssue(
        unmatchedSchemaMessage(
          event.currentTarget,
          first?.code === 'invalid_union'
            ? (first.errors[0] ?? input.error.issues)
            : input.error.issues,
        ),
      );
      return;
    }
    if (!verification.authorize()) return;
    busy.current = true;
    setSaving(true);
    onBusy(true);
    setError(undefined);
    try {
      const saved = await erp<ChequeRecord>(
        generation,
        path,
        scope,
        {},
        { method: 'POST', body: input.data },
      );
      setSavedHere(true);
      onSaved(saved);
      onEdited(false);
      dirty(false);
      void refreshAfterChange(path);
    } catch (error) {
      if (!verification.promptFor(error)) setError(error);
      if (error instanceof ApiError && error.code === 'CHEQUE_ALREADY_DEPOSITED') {
        setSource(undefined);
        void sources.refetch();
      }
    } finally {
      busy.current = false;
      setSaving(false);
      onBusy(false);
    }
  }

  return (
    <>
      {savedHere && <Notice tone="success" title={titles[kind] + ' saved'} />}
      {verification.dialog}
      {Boolean(error ?? lookupError) && <Failure error={error ?? lookupError} />}
      {issue && <Notice tone="error" title={issue} />}
      {!record && !canLoadForm && (
        <Notice
          tone="warning"
          title="Account and fiscal-year access is required to record cheque entries."
        />
      )}
      <form onSubmit={(event) => void save(event)}>
        <Panel
          title={record ? 'Saved entry' : 'Cheque information'}
          icon={<ClipboardList size={17} />}
        >
          <fieldset className="cheque-fields" disabled={saving}>
            <label>
              Entry no.
              <input readOnly value={record?.id ?? ''} placeholder="Assigned on save" />
            </label>
            {payment && (
              <label>
                Voucher no.
                <input
                  data-validation-field="voucherReference"
                  value={record?.voucherReference ?? fields.voucherReference}
                  readOnly={Boolean(record)}
                  maxLength={64}
                  onChange={(event) => {
                    field('voucherReference', event.target.value);
                  }}
                />
              </label>
            )}
            <label>
              {deposit ? 'Deposit date' : 'Entry date'}
              <DateInput
                type="date"
                required
                data-validation-field="entryDate"
                value={record?.entryDate ?? fields.entryDate}
                readOnly={Boolean(record)}
                onChange={(event) => {
                  field('entryDate', event.target.value);
                }}
              />
            </label>
            <label>
              Fiscal year
              {record ? (
                <input readOnly value={record.financialYearCode} />
              ) : (
                <select
                  required
                  data-validation-field="financialYearId"
                  value={yearId}
                  onChange={(event) => {
                    setSelectedYear(event.target.value);
                    change();
                  }}
                >
                  <option value="">
                    {years.isPending && canLoadForm
                      ? 'Loading fiscal years…'
                      : 'Select an entry date in a fiscal year'}
                  </option>
                  {yearChoices.map((year) => (
                    <option key={year.id} value={year.id}>
                      {year.code} · {accountingDay(year.startDate)} – {accountingDay(year.endDate)}
                    </option>
                  ))}
                </select>
              )}
            </label>
            {deposit && !record ? (
              <SearchSelect
                label="Cheque no."
                required
                validationField="receivedChequeId"
                value={source?.id}
                selectedLabel={source && source.chequeNumber + ' · ' + source.bankName}
                placeholder="Select a received cheque"
                searchHint="Cheque number or bank"
                maxLength={120}
                disabled={saving}
                pending={sources.isFetching || sourceSearch.trim() !== sourceQuery}
                options={(sources.data?.items ?? []).map((item) => ({
                  id: item.id,
                  label: item.chequeNumber + ' · ' + item.bankName,
                  detail:
                    accountingDay(item.chequeDate) +
                    ' · ' +
                    chequeMoney(item.amount) +
                    ' ' +
                    item.currency +
                    ' · ' +
                    item.creditAccountName,
                }))}
                onSearch={setSourceSearch}
                onSelect={(id) => {
                  setSource(sources.data?.items.find((item) => item.id === id));
                  change();
                }}
              />
            ) : (
              <label>
                Cheque no.
                <input
                  required
                  maxLength={40}
                  data-validation-field="chequeNumber"
                  value={instrument.chequeNumber}
                  readOnly={Boolean(record)}
                  onChange={(event) => {
                    field('chequeNumber', event.target.value);
                  }}
                />
              </label>
            )}
            <label>
              Cheque date
              <DateInput
                type="date"
                required={!deposit}
                data-validation-field="chequeDate"
                value={deposit && !record && !source ? '' : instrument.chequeDate}
                readOnly={deposit || Boolean(record)}
                onChange={(event) => {
                  field('chequeDate', event.target.value);
                }}
              />
            </label>
            {!payment && (
              <label>
                Bank name
                <input
                  required={!deposit}
                  maxLength={120}
                  data-validation-field="bankName"
                  value={instrument.bankName}
                  readOnly={deposit || Boolean(record)}
                  onChange={(event) => {
                    field('bankName', event.target.value);
                  }}
                />
              </label>
            )}
            {!deposit && (
              <label className="cheque-flag">
                <input
                  type="checkbox"
                  checked={instrument.cashCheque}
                  disabled={Boolean(record)}
                  onChange={(event) => {
                    field('cashCheque', event.target.checked);
                  }}
                />{' '}
                Cash cheque
              </label>
            )}
          </fieldset>
          <fieldset className="cheque-fields cheque-amounts" disabled={saving}>
            {accountInput(
              'credit',
              payment ? 'Payment from / credit' : 'Receive from / credit',
              payment ? banks : eligible,
            )}
            {payment && !record && (
              <label>
                Posted balance ({company.baseCurrency})
                <input
                  readOnly
                  value={balance.data ? chequeMoney(balance.data.totals.closing) : ''}
                  placeholder={balance.isFetching ? 'Loading…' : 'Select a bank account'}
                />
              </label>
            )}
            <label>
              {payment ? 'Amount' : 'Receive amount'} ({record?.currency ?? company.baseCurrency})
              <input
                inputMode="decimal"
                required={!deposit}
                data-validation-field="amount"
                value={instrument.amount}
                readOnly={deposit || Boolean(record)}
                onChange={(event) => {
                  field('amount', event.target.value);
                }}
              />
            </label>
            {kind !== 'receive' &&
              accountInput(
                'debit',
                payment ? 'Payment to / debit' : 'Deposit to / debit',
                deposit ? banks : eligible,
              )}
            {deposit && record && (
              <label>
                Received entry no.
                <input readOnly value={record.receivedChequeId ?? ''} />
              </label>
            )}
            <label className="cheque-note">
              Note
              <textarea
                rows={1}
                maxLength={500}
                value={record?.note ?? fields.note}
                readOnly={Boolean(record)}
                onChange={(event) => {
                  field('note', event.target.value);
                }}
              />
            </label>
          </fieldset>
        </Panel>
        {!record && (
          <div className="cheque-save">
            <small>Records cheque activity. Ledger posting and bank clearance are separate.</small>
            <Button type="submit" disabled={saving || !yearId || !canLoadForm}>
              <Save size={15} /> {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        )}
      </form>
      {record && (
        <ChequeEvents
          key={record.id}
          record={record}
          onSaved={(updated) => {
            setSavedHere(false);
            onSaved(updated);
          }}
          onBusy={onBusy}
          onEdited={onEdited}
        />
      )}
    </>
  );
}

function ChequeDataList({
  kind,
  onSelect,
  active,
  synthetic,
}: {
  synthetic: boolean;
  active: boolean;
  kind: ChequeKind;
  onSelect: (entry: ChequeRecord) => void;
}) {
  const { caps } = useCompany();
  const [filters, setFilters] = useState(blankFilters);
  const [applied, setApplied] = useState(blankFilters);
  const [cursors, setCursors] = useState<string[]>([]);
  const list = useRegister(
    {
      kind,
      ...(applied.from && { from: applied.from }),
      ...(applied.to && { to: applied.to }),
      ...(applied.search && { search: applied.search }),
      ...(cursors.at(-1) && { cursor: cursors.at(-1) }),
    },
    active,
  );
  const next = list.data?.nextCursor;
  const summary = list.data?.summary;
  const items = list.data?.items ?? [];
  const reversed = Boolean(filters.from && filters.to && filters.from > filters.to);
  const allowed = active && canPrintCheque(caps, kind);
  const ready =
    allowed &&
    items.length > 0 &&
    !list.isFetching &&
    !list.error &&
    !list.isPlaceholderData &&
    filters.from === applied.from &&
    filters.to === applied.to &&
    filters.search === applied.search;
  return (
    <div className="financial-report cheque-print-region">
      <Panel
        title="Data List"
        aside={
          allowed ? (
            <Button
              type="button"
              variant="outline"
              disabled={!ready}
              title="Print the displayed page after applying your filters"
              onClick={() => {
                if (ready) window.print();
              }}
            >
              <Printer size={15} />
              Print page / Save PDF
            </Button>
          ) : undefined
        }
      >
        <form
          className="cheque-fields"
          onSubmit={(event) => {
            event.preventDefault();
            if (reversed) return;
            if (JSON.stringify(applied) === JSON.stringify(filters) && cursors.length === 0)
              void list.refetch();
            setCursors([]);
            setApplied(filters);
          }}
        >
          <label>
            From
            <DateInput
              type="date"
              value={filters.from}
              onChange={(event) => {
                setFilters({ ...filters, from: event.target.value });
              }}
            />
          </label>
          <label>
            To
            <DateInput
              type="date"
              value={filters.to}
              onChange={(event) => {
                setFilters({ ...filters, to: event.target.value });
              }}
            />
          </label>
          <label>
            Cheque, bank or reference
            <input
              type="search"
              value={filters.search}
              maxLength={120}
              onChange={(event) => {
                setFilters({ ...filters, search: event.target.value });
              }}
            />
          </label>
          <div className="cheque-filter-actions">
            <Button type="submit" disabled={reversed || list.isFetching}>
              <Search size={15} /> Search
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCursors([]);
                setApplied(blankFilters);
                setFilters(blankFilters);
              }}
            >
              Reset
            </Button>
          </div>
          {reversed && <small role="alert">Choose an end date on or after the start date.</small>}
        </form>
        {summary && !list.error && (
          <div className="cheque-summary" aria-label="Register totals">
            <span>
              Outstanding <strong>{summary.outstanding}</strong>
            </span>
            <span>
              Overdue <strong>{summary.overdue}</strong>
            </span>
            <span>
              Cleared <strong>{summary.cleared}</strong>
            </span>
            <span>
              Bounced <strong>{summary.bounced}</strong>
            </span>
            <span>
              Cancelled <strong>{summary.cancelled}</strong>
            </span>
          </div>
        )}
        {list.error ? (
          <Failure error={list.error} />
        ) : (
          <div
            className="table-region table-scroll"
            tabIndex={0}
            aria-label={titles[kind] + ' register'}
          >
            <table className="cheque-register">
              <thead>
                <tr>
                  <th scope="col">Entry date</th>
                  <th scope="col">Cheque no.</th>
                  {kind === 'payment' && <th scope="col">Voucher no.</th>}
                  <th scope="col">Cheque date</th>
                  <th scope="col">Bank</th>
                  <th scope="col">Credit account</th>
                  {kind !== 'receive' && <th scope="col">Debit account</th>}
                  <th scope="col" className="amount">
                    Amount
                  </th>
                  <th scope="col">Status</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((entry) => (
                  <tr key={entry.id}>
                    <td>{accountingDay(entry.entryDate)}</td>
                    <td>{entry.chequeNumber}</td>
                    {kind === 'payment' && <td>{entry.voucherReference || '—'}</td>}
                    <td>{accountingDay(entry.chequeDate)}</td>
                    <td>{entry.bankName}</td>
                    <td>{entry.creditAccountName}</td>
                    {kind !== 'receive' && <td>{entry.debitAccountName}</td>}
                    <td className="amount">
                      {chequeMoney(entry.amount)} {entry.currency}
                    </td>
                    <td>
                      <ChequeStatus record={entry} />
                    </td>
                    <td>
                      <Button
                        variant="outline"
                        onClick={() => {
                          onSelect(entry);
                        }}
                        aria-label={`View cheque ${entry.chequeNumber}`}
                      >
                        View
                      </Button>
                    </td>
                  </tr>
                ))}
                {items.length === 0 && (
                  <tr>
                    <td
                      colSpan={kind === 'receive' ? 8 : kind === 'deposit' ? 9 : 10}
                      className="cheque-empty"
                    >
                      {list.isFetching ? 'Loading cheque entries…' : 'No cheque entries match.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        <div className="cheque-pagination">
          <Button
            variant="outline"
            disabled={!cursors.length || list.isFetching}
            onClick={() => {
              setCursors(cursors.slice(0, -1));
            }}
          >
            Previous
          </Button>
          <span>Page {cursors.length + 1}</span>
          <Button
            variant="outline"
            disabled={!next || list.isFetching}
            onClick={() => {
              if (next) setCursors([...cursors, next]);
            }}
          >
            Next
          </Button>
        </div>
      </Panel>
      {ready && (
        <ChequePrint
          items={items}
          page={cursors.length + 1}
          hasMore={!!next}
          filters={applied}
          kind={kind}
          synthetic={synthetic}
        />
      )}
    </div>
  );
}
