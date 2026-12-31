'use client';
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Banknote,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  Ellipsis,
  ReceiptText,
  RotateCw,
  Search,
  TriangleAlert,
} from 'lucide-react';
import type { ExpenseItem, ExpensePlan, ExpenseRule } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import type { Register } from './commitments';
import { BulkBills } from './hub';
import {
  BillPayment,
  confirmChange,
  type Save,
  type StartPayment,
  type EditIntent,
} from './bill-actions';
import {
  bySchedule,
  canChangeBill,
  defaults,
  filtersSchema,
  kindNames,
  paymentReady,
  periodMatches,
  progressFor,
  restoreFilters,
  stateMatches,
  type Filters,
} from './register-model';
import { paymentStatus, remaining, status, sum } from './model';

export function useExpenseFilters(
  key: string,
  today: string,
  view: string | null,
  kind: string | null,
) {
  const [filters, setFilters] = useState<Filters>(() => {
    let saved: unknown;
    try {
      saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    } catch {
      /* Browser storage is optional. */
    }
    return restoreFilters(today, saved, view, kind);
  });
  const [term, search] = useState('');
  const [page, jump] = useState(0);
  function change(changeSet: Partial<Filters>) {
    const next = { ...filters, ...changeSet };
    setFilters(next);
    jump(0);
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Keep filters in memory. */
    }
  }
  function find(value: string) {
    search(value);
    jump(0);
  }
  return { filters, change, term, find, page, jump };
}
interface Actions {
  base: string;
  busy: boolean;
  write: boolean;
  create: boolean;
  cancel: boolean;
  show: (id: string) => void;
  save: Save;
  pay: StartPayment;
  edit: (plan: ExpensePlan, intent: EditIntent) => void;
}
function More({
  plan,
  item,
  actions,
}: {
  plan: ExpensePlan;
  item: ExpenseItem | undefined;
  actions: Actions;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const { show, save, edit, write, cancel, create, base, busy } = actions;
  const active = write && plan.state === 'active';
  const menu = useRef<HTMLDivElement>(null);
  function display() {
    const box = menu.current,
      button = trigger.current;
    if (!box || !button) return;
    if (box.matches(':popover-open')) {
      box.hidePopover();
      return;
    }
    const rect = button.getBoundingClientRect();
    box.showPopover({ source: button });
    box.style.left = String(Math.max(8, rect.right - box.offsetWidth)) + 'px';
    box.style.top =
      String(
        Math.max(
          8,
          rect.bottom + box.offsetHeight + 12 < window.innerHeight
            ? rect.bottom + 4
            : rect.top - box.offsetHeight - 4,
        ),
      ) + 'px';
    box.querySelector('button')?.focus();
  }
  const cmd = (action: Parameters<typeof confirmChange>[3]) => {
    confirmChange(plan, item, save, action);
  };
  return (
    <>
      <button
        className="ex-icon"
        type="button"
        aria-label={'Actions for ' + plan.rule.name}
        disabled={busy}
        aria-controls={id}
        ref={trigger}
        onClick={display}
      >
        <Ellipsis size={18} />
      </button>
      <div
        className="ex-menu"
        ref={menu}
        popover="auto"
        id={id}
        onClick={(e) => {
          e.currentTarget.hidePopover();
          trigger.current?.focus();
        }}
      >
        <button
          type="button"
          onClick={() => {
            show(item?.id ?? plan.id);
          }}
        >
          View details
        </button>
        {item && (
          <WorkspaceLink href={base + '/calendar?entry=' + item.id}>
            <CalendarDays size={14} /> View in Calendar
          </WorkspaceLink>
        )}
        {active && (
          <button
            type="button"
            onClick={() => {
              edit(plan, 'edit');
            }}
          >
            Edit future payments
          </button>
        )}
        {create && (
          <button
            type="button"
            onClick={() => {
              edit(plan, 'copy');
            }}
          >
            Duplicate
          </button>
        )}
        {active && item && canChangeBill(item) && item.status === 'open' && (
          <button
            type="button"
            onClick={() => {
              cmd('skip');
            }}
          >
            Skip this cycle
          </button>
        )}
        {active && item?.status === 'skipped' && (
          <button
            type="button"
            onClick={() => {
              cmd('restore');
            }}
          >
            Restore cycle
          </button>
        )}
        {write && plan.state !== 'cancelled' && (
          <button
            type="button"
            onClick={() => {
              cmd(plan.state === 'active' ? 'pause' : 'resume');
            }}
          >
            {plan.state === 'active' ? 'Pause' : 'Resume'}
          </button>
        )}
        {cancel && plan.state !== 'cancelled' && (
          <button
            className="ex-danger"
            type="button"
            onClick={() => {
              cmd('cancel');
            }}
          >
            Cancel future payments
          </button>
        )}
      </div>
    </>
  );
}

function History({
  plan,
  items,
  base,
  show,
}: {
  plan: ExpensePlan;
  items: ExpenseItem[];
  base: string;
  show: Actions['show'];
}) {
  const paid = items.filter((i) => i.payments.length || i.accrual);
  return (
    <div className="ex-history">
      <div>
        <strong>Payment history · {plan.rule.name}</strong>
        <button
          type="button"
          className="text-link"
          onClick={() => {
            show(plan.id);
          }}
        >
          Open schedule
        </button>
      </div>
      {paid.length === 0 && <small>No linked vouchers or journals yet.</small>}
      {paid.map((i) => (
        <Fragment key={i.id}>
          {i.accrual && (
            <div>
              <span>Due {i.due}</span>
              <WorkspaceLink href={base + '/journals/' + i.accrual.id}>
                {i.accrual.number ?? 'Recognition journal'}
              </WorkspaceLink>
              <span>{i.accrual.state}</span>
              <b>{exact(i.amount)}</b>
            </div>
          )}
          {i.payments.map((p) => (
            <div key={p.id}>
              <span>Due {i.due}</span>
              <WorkspaceLink href={base + '/payment-vouchers/' + p.id}>
                {p.number ?? 'Payment Voucher'}
              </WorkspaceLink>
              <span>
                {p.date} · {p.status}
              </span>
              <b>{exact(p.amount)}</b>
            </div>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

const labels: Record<Filters['state'], string> = {
  all: 'All statuses',
  outstanding: 'Outstanding',
  paid: 'Paid in full',
  overdue: 'Overdue',
  unconfirmed: 'Awaiting bill',
  partial: 'Partially paid',
  pending: 'Pending approval / draft',
  payable: 'Recorded liability',
  payments: 'Has payments',
  history: 'All cycles incl. inactive',
};
const tabs = ['All expenses', 'Outstanding', 'Paid', 'All schedules'] as const;
const pageSize = 50;
interface Row {
  plan: ExpensePlan;
  item?: ExpenseItem;
}
export function ExpenseRegister({
  data,
  today,
  refresh,
  actions,
  controls,
}: {
  data: Register;
  today: string;
  refresh: () => void;
  actions: Actions;
  controls: ReturnType<typeof useExpenseFilters>;
}) {
  const { filters, change, term, find, page, jump } = controls;
  const { type, month, state, period, schedules } = filters;
  const { base, show, write, create, pay, busy, save } = actions;
  const [open, expand] = useState<{ id: string; mode: 'pay' | 'history' }>();
  useEffect(() => {
    expand(undefined);
  }, [term, filters, page]);
  const grouped = useMemo(() => bySchedule(data.items), [data.items]);
  const plans = useMemo(() => new Map(data.plans.map((p) => [p.id, p])), [data.plans]);
  const needle = term.trim().toLowerCase();
  const matches = (r: ExpenseRule, ref = '') =>
    (type === 'all' || r.kind === type) &&
    (!needle ||
      [r.name, r.vendor, r.category, r.reference, ref].join(' ').toLowerCase().includes(needle));
  const inRange = periodMatches(filters, today);
  const scoped = data.items.filter((i) => inRange(i) && matches(i.rule, i.reference));
  const live = scoped.filter((i) => i.status === 'open');
  const bills = scoped.filter((i) => stateMatches(i, state, today));
  const rows: Row[] = schedules
    ? data.plans.filter((p) => matches(p.rule)).map((plan) => ({ plan }))
    : bills.flatMap((item) => {
        const plan = plans.get(item.planId);
        return plan ? [{ plan, item }] : [];
      });
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1);
  const start = current * pageSize;
  const activeTab = schedules ? 3 : state === 'outstanding' ? 1 : state === 'paid' ? 2 : 0;
  const totals = [
    ['Scheduled', 'all', ReceiptText, sum(live, (i) => i.amount)],
    ['Estimated', 'unconfirmed', Clock3, sum(live.filter((i) => !i.confirmed))],
    ['Paid to date', 'payments', CheckCircle2, sum(live, (i) => i.paid)],
    ['Outstanding', 'outstanding', Banknote, sum(live)],
    ['Overdue', 'overdue', TriangleAlert, sum(live.filter((i) => i.due < today))],
  ] as const;
  function toggle(id: string, mode: 'pay' | 'history') {
    expand(open?.mode === mode && open.id === id ? undefined : { id, mode });
  }
  const reset = () => {
    find('');
    change(defaults(today));
  };
  return (
    <>
      {!schedules && (
        <div className="expense-kpis ex-totals">
          {totals.map(([name, key, Icon, total]) => (
            <button
              key={key}
              type="button"
              data-kind={key}
              aria-pressed={state === key}
              onClick={() => {
                change({ state: state === key ? 'all' : key });
              }}
            >
              <span>
                <Icon size={15} />
                {name}
              </span>
              <b>{exact(total.toFixed())}</b>
            </button>
          ))}
        </div>
      )}
      <section className="ex-register" aria-label="Manage expense records">
        <div className="ex-top">
          <div className="ex-tabs" role="group" aria-label="Expense views">
            {tabs.map((tab, n) => (
              <button
                type="button"
                key={tab}
                aria-pressed={n === activeTab}
                onClick={() => {
                  change({
                    schedules: n === 3,
                    state: n === 1 ? 'outstanding' : n === 2 ? 'paid' : 'all',
                  });
                }}
              >
                {tab}
              </button>
            ))}
          </div>
          <div className="ex-tools">
            <span role="status">
              {rows.length}{' '}
              {schedules
                ? rows.length === 1
                  ? 'schedule'
                  : 'schedules'
                : rows.length === 1
                  ? 'bill'
                  : 'bills'}
            </span>
            <button type="button" className="text-link" onClick={reset}>
              Reset filters
            </button>
            <button type="button" className="ex-icon" aria-label="Refresh" onClick={refresh}>
              <RotateCw size={15} />
            </button>
          </div>
        </div>
        <div className="ex-filter">
          <label className="ex-search">
            <Search size={15} />
            <input
              type="search"
              aria-label="Find expense"
              placeholder="Search expenses, payees or references"
              value={term}
              onChange={(e) => {
                find(e.target.value);
              }}
            />
          </label>
          <select
            aria-label="Expense type"
            value={type}
            onChange={(e) => {
              change({ type: filtersSchema.shape.type.parse(e.target.value) });
            }}
          >
            <option value="all">All types</option>
            {Object.entries(kindNames).map(([k, name]) => (
              <option value={k} key={k}>
                {name}
              </option>
            ))}
          </select>
          {!schedules && (
            <>
              <select
                aria-label="Period"
                value={period}
                onChange={(e) => {
                  change({ period: filtersSchema.shape.period.parse(e.target.value) });
                }}
              >
                <option value="month">Billing month</option>
                <option value="all">All dates</option>
                {['Today', 'Next 7 days', 'Next 30 days', 'Next 90 days'].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              {period === 'month' && (
                <input
                  type="month"
                  aria-label="Billing month"
                  min="1900-01"
                  max="9799-12"
                  value={month}
                  onChange={(e) => {
                    const v = filtersSchema.shape.month.safeParse(e.target.value);
                    if (v.success) change({ month: v.data });
                  }}
                />
              )}
              <select
                aria-label="Payment status"
                value={state}
                onChange={(e) => {
                  change({ state: filtersSchema.shape.state.parse(e.target.value) });
                }}
              >
                {Object.entries(labels).map(([k, label]) => (
                  <option value={k} key={k}>
                    {label}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
        {write && !schedules && period === 'month' && (
          <BulkBills key={month} rows={bills} save={save} busy={busy} />
        )}
        <div className="expense-scroll ex-table" data-schedules={schedules}>
          <table>
            <thead>
              <tr>
                <th>Expense</th>
                <th>Vendor / payee</th>
                <th>Type</th>
                <th>{schedules ? 'First due' : 'Due date'}</th>
                <th>Amount</th>
                <th>{schedules ? 'Frequency' : 'Outstanding'}</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(start, start + pageSize).map(({ plan, item }) => {
                const id = item?.id ?? plan.id;
                const name = item?.rule ?? plan.rule;
                const children = grouped.get(plan.id) ?? [];
                const progress =
                  name.kind === 'instalment' ? progressFor(plan.rule, children) : null;
                const expanded = open?.id === id;
                const proof =
                  item &&
                  item.rule.evidence &&
                  !item.reference &&
                  !data.files.some((f) => f.itemId === item.id);
                const quick = !!item && write && create && paymentReady(item) && !proof;
                const needsBill =
                  !!item &&
                  write &&
                  item.status === 'open' &&
                  (!item.confirmed || (proof && paymentReady(item)));
                const stateLabel = item ? paymentStatus(item, today) : plan.state;
                return (
                  <Fragment key={id}>
                    <tr data-open={expanded}>
                      <td>
                        <div className="ex-name">
                          <button
                            type="button"
                            aria-label={
                              'Payment history for ' + name.name + ' ' + (item?.due ?? 'schedule')
                            }
                            aria-expanded={expanded && open.mode === 'history'}
                            className="ex-icon"
                            onClick={() => {
                              toggle(id, 'history');
                            }}
                          >
                            {expanded && open.mode === 'history' ? (
                              <ChevronDown size={15} />
                            ) : (
                              <ChevronRight size={15} />
                            )}
                          </button>
                          <button
                            type="button"
                            className="ex-show"
                            onClick={() => {
                              show(id);
                            }}
                          >
                            <b>{name.name}</b>
                            <small>
                              {name.category}
                              {item?.reference ? ' · ' + item.reference : ''}
                            </small>
                          </button>
                        </div>
                      </td>
                      <td>{name.vendor || '—'}</td>
                      <td>
                        {kindNames[name.kind]}
                        {progress && (
                          <div className="ex-progress">
                            <progress
                              aria-label={'Repayment progress for ' + name.name}
                              value={progress.done}
                              max={progress.total || 1}
                            />
                            <small>
                              {progress.done}/{progress.total} paid
                            </small>
                          </div>
                        )}
                      </td>
                      <td>
                        {item?.due ?? name.start}
                        {item && name.kind === 'instalment' && (
                          <small>
                            Instalment {item.sequence} of {name.count}
                          </small>
                        )}
                      </td>
                      <td>{exact(item?.amount ?? name.amount)}</td>
                      <td>
                        {item
                          ? item.status === 'open'
                            ? exact(remaining(item).toFixed())
                            : '—'
                          : name.kind === 'once'
                            ? 'Once'
                            : String(name.interval) +
                              ' ' +
                              name.frequency +
                              (name.interval === 1 ? '' : 's')}
                      </td>
                      <td>
                        <span
                          className="expense-badge"
                          data-expense={
                            item
                              ? item.status === 'open' && remaining(item).gt(0) && item.due < today
                                ? 'overdue'
                                : status(item, today)
                              : plan.state
                          }
                        >
                          {stateLabel}
                        </span>
                      </td>
                      <td>
                        <div className="ex-row-actions">
                          {quick ? (
                            <Button
                              disabled={busy}
                              aria-expanded={expanded && open.mode === 'pay'}
                              onClick={() => {
                                toggle(id, 'pay');
                              }}
                            >
                              Pay
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              onClick={() => {
                                show(id);
                              }}
                            >
                              {needsBill ? 'Enter bill' : 'Details'}
                            </Button>
                          )}
                          <More plan={plan} item={item} actions={actions} />
                        </div>
                      </td>
                    </tr>
                    {expanded && (
                      <tr>
                        <td colSpan={8} className="ex-open">
                          {open.mode === 'pay' && quick ? (
                            <div className="expense-editor ex-pay">
                              <div className="expense-heading">
                                <b>
                                  {name.name} · {item.due}
                                </b>
                                <button
                                  className="text-link"
                                  type="button"
                                  onClick={() => {
                                    show(id);
                                  }}
                                >
                                  Review bill
                                </button>
                              </div>
                              <BillPayment key={item.version} item={item} busy={busy} pay={pay} />
                            </div>
                          ) : (
                            <History plan={plan} items={children} base={base} show={show} />
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {rows.length === 0 && (
          <div className="ex-empty">
            <ReceiptText size={23} />
            <b>
              {data.plans.length
                ? 'No matches for these filters'
                : schedules
                  ? 'No schedules yet'
                  : 'No expenses yet'}
            </b>
            {data.plans.length > 0 ? (
              <button type="button" className="text-link" onClick={reset}>
                Reset filters
              </button>
            ) : (
              create && <small>Choose New Expense to record a bill or set a schedule.</small>
            )}
          </div>
        )}
        {pages > 1 && (
          <div className="ex-tools ex-pager">
            <Button
              variant="outline"
              disabled={current === 0}
              onClick={() => {
                jump(current - 1);
              }}
            >
              Previous
            </Button>
            <span>
              {start + 1}–{Math.min(start + pageSize, rows.length)} of {rows.length}
            </span>
            <Button
              variant="outline"
              disabled={current + 1 === pages}
              onClick={() => {
                jump(current + 1);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </section>
    </>
  );
}
