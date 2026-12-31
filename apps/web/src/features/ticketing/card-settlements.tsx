'use client';
import { Fragment, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CalendarClock, Check, CreditCard, RefreshCw } from 'lucide-react';
import { allowsSection, type CardAction, type CardItem, type CardRegister } from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { DateInput } from '@/shared/date-input';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, exact } from '@/shared/format';
import { SearchSelect } from '@/shared/search-select';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { netDeposit, validAmount } from './card-values';
import { ticketPath, TicketFeedback, useTicketCommand } from './ticketing-data';
import './card-settlements.css';

const path = ticketPath + '/cards';
const limit = 100;
type Adjustment = Extract<CardAction, { action: 'exception' }>['kind'] | 'reschedule';
type Command = Extract<CardAction, { action: 'settle' | 'exception' | 'reschedule' }>;
type Payload<T> = T extends Command ? Omit<T, 'operationId'> : never;
type Save = (payload: Payload<Command>) => Promise<void>;
interface Draft {
  date: string;
  reference: string;
  backdateReason: string;
  reason: string;
  amount: string;
  fees: Record<string, string>;
}
const emptyDraft = (date = ''): Draft => ({
  date,
  reference: '',
  backdateReason: '',
  reason: '',
  amount: '',
  fees: {},
});
const names: Record<Adjustment, string> = {
  reschedule: 'Change expected date',
  dispute: 'Open dispute',
  release: 'Release dispute',
  chargeback: 'Record chargeback',
  recovery: 'Record recovery',
};
const states: Record<CardItem['status'], string> = {
  pending: 'Pending',
  settled: 'Settled',
  dispute: 'In dispute',
  chargeback: 'Charged back',
};
type DateKey = 'capturedOn' | 'expectedDate' | 'paidOn';
interface Filter {
  term: string;
  sale: string;
  bank: string;
  status: string;
  date: string;
  field: DateKey;
}
const noFilters: Filter = {
  term: '',
  sale: '',
  bank: '',
  status: '',
  date: '',
  field: 'expectedDate',
};
const overdue = (item: CardItem, today: string) => !item.payoutId && item.expectedDate < today;
const branchName = (x: CardItem) => x.branch ?? '';
const pending = (x: CardItem) => x.status === 'pending' && !x.payoutId;
export function cardActions(item: CardItem): Adjustment[] {
  if (item.status === 'chargeback') return ['recovery'];
  if (pending(item)) return ['reschedule', 'dispute'];
  if (item.status === 'dispute') return item.payoutId ? ['release', 'chargeback'] : ['release'];
  return item.payoutId ? ['dispute', 'chargeback'] : [];
}
export function matchesCard(x: CardItem, filters: Filter, today: string) {
  const { term, sale, bank, status, date, field } = filters;
  return (
    (!sale || x.saleId === sale) &&
    (!bank || bank === x.bankId) &&
    (!date || x[field] === date) &&
    (!status ||
      (status === 'overdue'
        ? overdue(x, today)
        : status === 'settled'
          ? !!x.payoutId
          : status === 'pending'
            ? !x.payoutId
            : x.status === status)) &&
    (!term.trim() ||
      [x.reference, x.receipt, x.bank, x.depositReference, branchName(x)]
        .join(' ')
        .toLowerCase()
        .includes(term.trim().toLowerCase()))
  );
}
export function cardMovement(rows: CardItem[]) {
  let deposited = dec('0'),
    chargebacks = dec('0'),
    recoveries = dec('0');
  for (const row of rows) {
    if (!row.payoutId) continue;
    deposited = deposited.plus(dec(row.net));
    for (const e of row.history) {
      if (!e.journalId) continue;
      if (e.kind === 'chargeback') chargebacks = chargebacks.plus(dec(row.amount));
      if (e.kind === 'recovery') recoveries = recoveries.plus(dec(row.amount));
    }
  }
  return {
    deposited: deposited.toFixed(2),
    chargebacks: chargebacks.toFixed(2),
    recoveries: recoveries.toFixed(2),
    net: deposited.minus(chargebacks).plus(recoveries).toFixed(2),
  };
}
export function cardAccess(permissions: readonly string[], post: boolean, pay: boolean) {
  const write = post && permissions.includes('travel.ticketing.collect');
  const settle = write && permissions.includes('accounting.journal.post');
  return {
    settle,
    allow: (kind: Adjustment) => {
      if (kind === 'chargeback')
        return settle && pay && permissions.includes('travel.ticketing.pay');
      if (kind === 'recovery') return settle;
      return write;
    },
  };
}
function lastEvent(item: CardItem) {
  return item.history.reduce(
    (last, e) => (e.kind !== 'reschedule' && e.date > last ? e.date : last),
    item.paidOn ?? item.capturedOn,
  );
}
export function settlementBatch(rows: CardItem[], fees: Record<string, string>, amount: string) {
  const first = rows[0];
  let gross = dec('0'),
    fee = dec('0'),
    earliest = '';
  const lines = rows.map((x) => ({ id: x.id, fee: fees[x.id] ?? x.fee }));
  const available =
    !!first &&
    rows.length <= limit &&
    new Set(rows.map((x) => x.id)).size === rows.length &&
    rows.every((x) => pending(x) && x.bankId === first.bankId && x.branchId === first.branchId);
  let valid = true;
  for (const item of rows) {
    const charge = fees[item.id] ?? item.fee;
    if (!netDeposit(item.amount, charge)) {
      valid = false;
      continue;
    }
    gross = gross.plus(dec(item.amount));
    fee = fee.plus(dec(charge));
    const start = lastEvent(item);
    if (start > earliest) earliest = start;
  }
  const net = gross.minus(fee);
  const difference = valid && validAmount(amount) ? dec(amount).minus(net) : null;
  return {
    available,
    lines,
    earliest,
    valid,
    gross: gross.toFixed(2),
    fee: fee.toFixed(2),
    net: net.toFixed(2),
    difference: difference?.toFixed(2),
    matches: available && valid && difference?.eq('0') === true,
  };
}
function sum(rows: CardItem[], field: 'amount' | 'net') {
  return exact(rows.reduce((total, row) => total.plus(dec(row[field])), dec('0')).toFixed(2));
}
function History({ item, base }: { item: CardItem; base: string }) {
  return (
    <div className="payout-history">
      <div>
        <WorkspaceLink className="text-link" href={base + '/ticketing/' + item.voucherId}>
          Receipt voucher
        </WorkspaceLink>
        <span>
          Captured {accountingDay(item.capturedOn)} · {item.reference}
        </span>
        {item.brand && item.brand !== 'other' && <span>{item.brand.toUpperCase()}</span>}
      </div>
      {item.paidOn && (
        <div>
          <strong>Settlement</strong>
          <span>
            {accountingDay(item.paidOn)} · {item.depositReference}
          </span>
          {item.journalId && (
            <WorkspaceLink className="text-link" href={base + '/posted/' + item.journalId}>
              Settlement journal
            </WorkspaceLink>
          )}
        </div>
      )}
      {item.history.map((e, index) => (
        <div key={index}>
          <strong>{Object.hasOwn(names, e.kind) ? names[e.kind as Adjustment] : e.kind}</strong>
          <span>
            {accountingDay(e.date)}
            {e.reference ? ' · ' + e.reference : ''}
          </span>
          <span>{e.reason}</span>
          {e.journalId && (
            <WorkspaceLink className="text-link" href={base + '/posted/' + e.journalId}>
              Journal
            </WorkspaceLink>
          )}
        </div>
      ))}
    </div>
  );
}

function Review({
  rows,
  change,
  today,
  currency,
  save,
  cancel,
  locked,
}: {
  rows: CardItem[];
  change: Adjustment | undefined;
  today: string;
  currency: string;
  save: Save;
  cancel: () => void;
  locked: boolean;
}) {
  const first = rows[0];
  const [draft, set] = useState(() =>
    emptyDraft(change === 'reschedule' ? first?.expectedDate : today),
  );
  const patch = (values: Partial<Draft>) => {
    set((old) => ({ ...old, ...values }));
  };
  if (!first) return null;
  const schedule = change === 'reschedule',
    posting = !change || change === 'chargeback' || change === 'recovery';
  const batch = settlementBatch(rows, draft.fees, draft.amount);
  const minDate = schedule ? first.capturedOn : change ? lastEvent(first) : batch.earliest;
  const backdated = posting && draft.date < today && !!draft.date;
  const reference = draft.reference.trim(),
    reason = draft.reason.trim(),
    backdateReason = draft.backdateReason.trim();
  const unsafe = /(?:\d[ -]?){13,19}/.test(reference);
  const validDate = !!draft.date && draft.date >= minDate && (schedule || draft.date <= today);
  const valid =
    validDate &&
    (schedule || (!unsafe && !!reference)) &&
    (!backdated || (backdateReason.length >= 10 && !/(?:\d[ -]?){13,19}/.test(backdateReason))) &&
    (change
      ? cardActions(first).includes(change) &&
        reason.length >= (schedule ? 3 : 10) &&
        !/(?:\d[ -]?){13,19}/.test(reason)
      : batch.matches);
  function payload(item: CardItem): Payload<Command> {
    const date = draft.date;
    if (change === 'reschedule')
      return { action: 'reschedule', id: item.id, expectedDate: date, reason };
    const evidence = { date, reference, ...(backdated ? { backdateReason } : {}) };
    return change
      ? { action: 'exception', kind: change, captureId: item.id, reason, ...evidence }
      : {
          action: 'settle',
          bankId: item.bankId,
          statementAmount: draft.amount,
          lines: batch.lines,
          ...evidence,
        };
  }
  const header = change ? names[change] : 'Confirm bank deposit';
  return (
    <Panel
      title={header}
      aside={
        <span>
          {first.bank} · {currency}
        </span>
      }
    >
      <form
        className="payout-review"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !locked) void save(payload(first));
        }}
      >
        {change ? (
          <div className="payout-summary">
            <strong>
              {first.receipt} · {first.reference} · {currency} {exact(first.amount)}
            </strong>
            <span>
              {schedule
                ? 'Only the expected deposit date will change.'
                : change === 'chargeback'
                  ? 'This takes the gross amount out of the bank and restores the clearing receivable. The original fee stays posted.'
                  : change === 'recovery'
                    ? 'The bank receives the full amount back. This clears the disputed receivable.'
                    : 'Updates the dispute history without moving funds.'}
            </span>
          </div>
        ) : (
          <>
            <div className="table-region">
              <table>
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Terminal reference</th>
                    <th className="payout-number">Gross</th>
                    <th className="payout-number">Estimated fee</th>
                    <th className="payout-number">Actual bank fee</th>
                    <th className="payout-number">Net deposit</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const fee = draft.fees[row.id] ?? row.fee;
                    const net = netDeposit(row.amount, fee);
                    return (
                      <tr key={row.id}>
                        <td>{row.receipt}</td>
                        <td>{row.reference}</td>
                        <td className="payout-number">{exact(row.amount)}</td>
                        <td className="payout-number">{exact(row.fee)}</td>
                        <td className="payout-number">
                          <DecimalInput
                            aria-label={'Actual fee for ' + row.receipt + ' ' + row.reference}
                            aria-invalid={!net}
                            required
                            value={fee}
                            onChange={(e) => {
                              patch({ fees: { ...draft.fees, [row.id]: e.target.value } });
                            }}
                          />
                          {!net && (
                            <small role="alert">
                              Use 0 or a fee below gross, to the nearest cent.
                            </small>
                          )}
                        </td>
                        <td className="payout-number">{net ? exact(net) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="payout-summary">
              <span>{rows.length} selected</span>
              {batch.valid && (
                <>
                  <span>
                    Gross <strong>{exact(batch.gross)}</strong>
                  </span>
                  <span>
                    Bank charges <strong>{exact(batch.fee)}</strong>
                  </span>
                  <span>
                    Net deposit{' '}
                    <strong>
                      {currency} {exact(batch.net)}
                    </strong>
                  </span>
                </>
              )}
            </div>
          </>
        )}
        <div className="payout-fields">
          <label>
            {schedule ? 'New expected deposit' : posting ? 'Bank transaction date' : 'Event date'}
            <DateInput
              min={minDate}
              max={schedule ? undefined : today}
              value={draft.date}
              required
              onChange={(e) => {
                patch({ date: e.target.value });
              }}
            />
            {!validDate && (
              <small role="alert">
                Choose {accountingDay(minDate)} or later{!schedule ? ' through today' : ''}.
              </small>
            )}
          </label>
          {!schedule && (
            <label>
              {posting ? 'Bank reference' : 'Dispute reference'}
              <input
                required
                value={draft.reference}
                maxLength={120}
                onChange={(e) => {
                  patch({ reference: e.target.value });
                }}
                placeholder="No card numbers"
                autoComplete="off"
              />
              {unsafe && <small role="alert">Use a reference without a card number.</small>}
            </label>
          )}
          {!change && (
            <label>
              Bank statement amount ({currency})
              <DecimalInput
                value={draft.amount}
                placeholder="Enter amount received"
                required
                onChange={(e) => {
                  patch({ amount: e.target.value });
                }}
              />
              {draft.amount && (
                <small role="status" className={batch.matches ? 'payout-match' : 'payout-warning'}>
                  {batch.matches
                    ? 'Matches net deposit'
                    : batch.difference
                      ? 'Difference ' + exact(batch.difference)
                      : 'Check the amount and fees.'}
                </small>
              )}
            </label>
          )}
          {change && (
            <label>
              Reason
              <input
                value={draft.reason}
                required
                minLength={schedule ? 3 : 10}
                maxLength={240}
                placeholder={schedule ? 'Why did the date change?' : 'At least 10 characters'}
                onChange={(e) => {
                  patch({ reason: e.target.value });
                }}
              />
              {/(?:\d[ -]?){13,19}/.test(reason) && (
                <small role="alert">Remove any card number.</small>
              )}
            </label>
          )}
          {backdated && (
            <label>
              Backdate reason
              <input
                required
                value={draft.backdateReason}
                minLength={10}
                maxLength={300}
                placeholder="At least 10 characters"
                onChange={(e) => {
                  patch({ backdateReason: e.target.value });
                }}
              />
              {/(?:\d[ -]?){13,19}/.test(backdateReason) && (
                <small role="alert">Remove any card number.</small>
              )}
            </label>
          )}
        </div>
        <div className="payout-controls">
          <Button variant="outline" type="button" disabled={locked} onClick={cancel}>
            {change ? 'Cancel' : 'Back to selection'}
          </Button>
          <Button type="submit" disabled={!valid || locked}>
            <Check size={16} />
            {change ? header : 'Post bank deposit'}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

const perPage = 30;
export function CardSettlements({ base }: { base: string }) {
  const query = useSearchParams();
  const date = query.get('date') ?? '';
  return (
    <Register
      key={base + '?' + query.toString()}
      sale={query.get('sale') ?? ''}
      date={/^\d{4}-\d\d-\d\d$/.test(date) ? date : ''}
      base={base}
    />
  );
}
function Register({ base, sale, date }: { base: string; sale: string; date: string }) {
  const { company, dirty, caps } = useCompany();
  const access = cardAccess(
    caps.permissions,
    allowsSection(caps.sectionAccess, '/ticketing/new-receipt', 'post'),
    allowsSection(caps.sectionAccess, '/payment-vouchers', 'post'),
  );
  const list = useCompanyQuery<CardRegister>(path, {}, true, () => 30000);
  const cmd = useTicketCommand('card-settlements', path + '/operations/');
  const [filters, filter] = useState({ ...noFilters, sale, date });
  const [picked, pick] = useState<string[]>([]);
  const [page, toPage] = useState(0);
  const [expanded, open] = useState('');
  const [review, edit] = useState<{ id: string; kind?: Adjustment }>();
  const [message, notify] = useState<{ title: string; journal?: string }>();
  const hasDraft = !!review || picked.length > 0;
  useEffect(() => {
    dirty(hasDraft);
    return () => {
      dirty(false);
    };
  }, [dirty, hasDraft]);
  const currency = company.baseCurrency;
  const data = list.data;
  if (!data)
    return list.error ? (
      <Failure error={list.error} />
    ) : (
      <Notice title="Loading card settlements…" />
    );
  const { today, items } = data;
  const banks = [...new Map(items.map((x) => [x.bankId, x.bank])).entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const rows = items.filter((x) => matchesCard(x, filters, today));
  const selected = new Set(picked);
  const selectedRows = items.filter((x) => selected.has(x.id));
  const anchor = selectedRows[0];
  const matches = (x: CardItem) =>
    !anchor || (anchor.bankId === x.bankId && anchor.branchId === x.branchId);
  const stale =
    selectedRows.length !== picked.length || selectedRows.some((x) => !pending(x) || !matches(x));
  const pendingRows = rows.filter((x) => !x.payoutId);
  const late = pendingRows.filter((x) => overdue(x, today));
  const paid = rows.filter((x) => !!x.payoutId);
  const held = rows.filter((x) => x.status === 'dispute');
  const movement = cardMovement(paid);
  const current = Math.min(page, Math.max(0, Math.ceil(rows.length / perPage) - 1));
  const visible = rows.slice(current * perPage, (current + 1) * perPage);
  const currentItem = review?.kind ? items.find((x) => x.id === review.id) : undefined;
  const changed = review?.kind
    ? !currentItem || !access.allow(review.kind) || !cardActions(currentItem).includes(review.kind)
    : stale || (!!review && !access.settle);
  const locked = cmd.working || !!(cmd.pending && !cmd.pending.absent);
  function update(v: Partial<Filter>) {
    filter((f) => ({ ...f, ...v }));
    toPage(0);
  }
  function reset() {
    edit(undefined);
    pick([]);
    open('');
  }
  function begin(id: string, kind?: Adjustment) {
    notify(undefined);
    edit(kind ? { id, kind } : { id });
    document.querySelector('.payout-page')?.scrollIntoView({ block: 'start' });
  }
  async function save(payload: Payload<Command>) {
    notify(undefined);
    const key = payload.action === 'exception' ? payload.kind : payload.action;
    const result = await cmd.run('card-' + key, path, payload);
    document.querySelector('.payout-page')?.scrollIntoView({ block: 'start' });
    if (!result) return;
    reset();
    const title = {
      settle: 'Bank deposit posted',
      reschedule: 'Expected deposit date updated',
      dispute: 'Dispute opened',
      release: 'Dispute released',
      chargeback: 'Chargeback posted',
      recovery: 'Recovery posted',
    }[key];
    notify(result.journalId ? { title, journal: result.journalId } : { title });
    await list.refetch();
  }
  return (
    <div className="stack payout-page">
      <PageHeading
        title="Card Settlements"
        subtitle={company.legalName + ' · ' + currency}
        icon={<CreditCard size={20} />}
        actions={
          <Button
            variant="outline"
            disabled={list.isFetching || cmd.working}
            onClick={() => void list.refetch()}
          >
            <RefreshCw size={15} />
            Refresh
          </Button>
        }
      />
      <TicketFeedback
        command={cmd}
        recover={() => {
          reset();
          void list.refetch();
        }}
      />

      {message && (
        <Notice title={message.title}>
          {message.journal && (
            <WorkspaceLink className="text-link" href={base + '/posted/' + message.journal}>
              View posted journal
            </WorkspaceLink>
          )}
        </Notice>
      )}
      {changed && (
        <Notice title="The selected payments have changed" tone="warning">
          <Button variant="outline" onClick={reset}>
            Clear selection
          </Button>
        </Notice>
      )}
      {review && !changed ? (
        <Review
          key={review.kind ?? 'batch'}
          rows={currentItem ? [currentItem] : selectedRows}
          change={review.kind}
          today={today}
          currency={currency}
          save={save}
          cancel={() => {
            edit(undefined);
          }}
          locked={locked}
        />
      ) : (
        <>
          <Panel
            title="Card payments"
            aside={
              <span>
                {rows.length} of {items.length}
              </span>
            }
          >
            <div className="payout-fields payout-filters">
              <label>
                Search
                <input
                  type="search"
                  value={filters.term}
                  placeholder="Receipt or reference"
                  onChange={(e) => {
                    update({ term: e.target.value });
                  }}
                />
              </label>
              <SearchSelect
                label="Destination bank"
                value={filters.bank}
                options={banks}
                onSelect={(bank) => {
                  update({ bank });
                }}
                placeholder="All banks"
                allowClear
              />
              <label>
                Status
                <select
                  value={filters.status}
                  onChange={(e) => {
                    update({ status: e.target.value });
                  }}
                >
                  <option value="">All statuses</option>
                  <option value="overdue">Overdue</option>
                  {Object.entries(states).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Date type
                <select
                  value={filters.field}
                  onChange={(e) => {
                    update({ field: e.target.value as DateKey });
                  }}
                >
                  <option value="expectedDate">Expected deposit</option>
                  <option value="capturedOn">Card payment</option>
                  <option value="paidOn">Bank deposit</option>
                </select>
              </label>
              <label>
                Date
                <DateInput
                  value={filters.date}
                  onChange={(e) => {
                    update({ date: e.target.value });
                  }}
                />
              </label>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  update(noFilters);
                }}
              >
                Clear filters
              </Button>
            </div>
            {filters.sale && (
              <div className="payout-scope">
                Filtered to one receipt{' '}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    update({ sale: '' });
                  }}
                >
                  Show all receipts
                </button>
              </div>
            )}
            <dl className="payout-kpis">
              <div>
                <dt>Pending gross · {pendingRows.length}</dt>
                <dd>{sum(pendingRows, 'amount')}</dd>
              </div>
              <div>
                <dt>Expected net</dt>
                <dd>{sum(pendingRows, 'net')}</dd>
              </div>
              <div>
                <dt>Overdue net · {late.length}</dt>
                <dd className={late.length ? 'payout-warning' : ''}>{sum(late, 'net')}</dd>
              </div>
              <div>
                <dt>Settled net · {paid.length}</dt>
                <dd className="payout-match">{exact(movement.deposited)}</dd>
              </div>
              <div>
                <dt>Disputed gross · {held.length}</dt>
                <dd>{sum(held, 'amount')}</dd>
              </div>
              <div>
                <dt>Chargebacks</dt>
                <dd>{exact(movement.chargebacks)}</dd>
              </div>
              <div>
                <dt>Recoveries</dt>
                <dd>{exact(movement.recoveries)}</dd>
              </div>
              <div>
                <dt>Net bank movement</dt>
                <dd>{exact(movement.net)}</dd>
              </div>
            </dl>
          </Panel>
          <Panel title="Settlement register" aside={currency}>
            {access.settle && (
              <div className="payout-controls">
                <span className="payout-selection">
                  {anchor ? (
                    <>
                      <strong>
                        {picked.length} selected · {sum(selectedRows, 'net')} expected
                      </strong>{' '}
                      · {anchor.bank} {branchName(anchor)}
                    </>
                  ) : (
                    'Select payments from one bank and branch for each deposit.'
                  )}
                </span>
                {picked.length > 0 && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      pick([]);
                    }}
                  >
                    Clear selection
                  </Button>
                )}
                <Button
                  disabled={locked || !anchor || stale}
                  onClick={() => {
                    begin('batch');
                  }}
                >
                  Review deposit
                </Button>
              </div>
            )}
            {rows.length === 0 ? (
              <div className="payout-empty">
                <CalendarClock size={21} />
                {items.length
                  ? 'No card payments match these filters.'
                  : 'No card payments yet. Select Credit card on a bank payment in New Receipt.'}
              </div>
            ) : (
              <div className="table-region">
                <table aria-label="Card settlement register">
                  <thead>
                    <tr>
                      <th>Select</th>
                      <th>Receipt / reference</th>
                      <th>Destination bank</th>
                      <th>Captured</th>
                      <th>Expected</th>
                      <th>Deposited</th>
                      <th className="payout-number">Gross</th>
                      <th className="payout-number">Fee</th>
                      <th className="payout-number">Net</th>
                      <th>Status</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((x) => {
                      const checked = selected.has(x.id);
                      const unavailable =
                        locked || !matches(x) || (!checked && picked.length >= limit);
                      const active = expanded === x.id;
                      return (
                        <Fragment key={x.id}>
                          <tr className={checked ? 'payout-selected' : ''}>
                            <td>
                              {access.settle && pending(x) && (
                                <input
                                  type="checkbox"
                                  title={
                                    !matches(x)
                                      ? 'Choose one bank and branch per deposit.'
                                      : undefined
                                  }
                                  aria-label={'Select ' + x.receipt + ' ' + x.reference}
                                  checked={checked}
                                  disabled={unavailable}
                                  onChange={(e) => {
                                    pick(
                                      e.target.checked
                                        ? [...picked, x.id]
                                        : picked.filter((id) => id !== x.id),
                                    );
                                  }}
                                />
                              )}
                            </td>
                            <td>
                              <WorkspaceLink
                                className="text-link"
                                href={base + '/ticketing/' + x.saleId}
                              >
                                {x.receipt}
                              </WorkspaceLink>
                              <small>{x.reference}</small>
                            </td>
                            <td>
                              {x.bank}
                              <small>{branchName(x)}</small>
                            </td>
                            <td>{accountingDay(x.capturedOn)}</td>
                            <td className={overdue(x, today) ? 'payout-warning' : ''}>
                              {accountingDay(x.expectedDate)}
                            </td>
                            <td>
                              {x.paidOn ? accountingDay(x.paidOn) : '—'}
                              <small>{x.depositReference}</small>
                            </td>
                            <td className="payout-number">{exact(x.amount)}</td>
                            <td className="payout-number">
                              {exact(x.fee)}
                              {!x.payoutId && <small>Estimated</small>}
                            </td>
                            <td className="payout-number">
                              <strong>{exact(x.net)}</strong>
                            </td>
                            <td>
                              <Status
                                value={
                                  x.payoutId ? 'Settled' : overdue(x, today) ? 'Overdue' : 'Pending'
                                }
                              />
                              {(x.status === 'dispute' || x.status === 'chargeback') && (
                                <Status value={states[x.status]} />
                              )}
                            </td>
                            <td>
                              <button
                                className="text-link"
                                type="button"
                                aria-expanded={active}
                                onClick={() => {
                                  open(active ? '' : x.id);
                                }}
                              >
                                {active ? 'Close' : 'Manage'}
                              </button>
                            </td>
                          </tr>
                          {active && (
                            <tr>
                              <td colSpan={11}>
                                <History item={x} base={base} />
                                <div className="payout-controls">
                                  {cardActions(x)
                                    .filter(access.allow)
                                    .map((kind) => (
                                      <Button
                                        variant="outline"
                                        type="button"
                                        key={kind}
                                        disabled={locked || picked.length > 0}
                                        onClick={() => {
                                          begin(x.id, kind);
                                        }}
                                      >
                                        {names[kind]}
                                      </Button>
                                    ))}
                                  {picked.length > 0 && (
                                    <span>
                                      Clear the batch selection to manage a single payment.
                                    </span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {rows.length > perPage && (
              <div className="payout-controls">
                <Button
                  variant="outline"
                  disabled={current === 0}
                  onClick={() => {
                    toPage(current - 1);
                  }}
                >
                  Previous
                </Button>
                <span>
                  Page {current + 1} of {Math.ceil(rows.length / perPage)}
                </span>
                <Button
                  variant="outline"
                  disabled={(current + 1) * perPage >= rows.length}
                  onClick={() => {
                    toPage(current + 1);
                  }}
                >
                  Next
                </Button>
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
