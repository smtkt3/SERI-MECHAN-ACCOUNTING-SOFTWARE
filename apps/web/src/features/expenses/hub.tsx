'use client';
import { useState } from 'react';
import {
  allowsSection,
  type TicketDashboard,
  type ExpenseItem,
  type ExpenseCommand,
  type ExpenseRule,
} from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { DecimalInput } from '@/shared/decimal-input';
import { Panel } from '@/shared/ui';
import { exact } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import {
  forecasts,
  insights,
  sum,
  remaining,
  periodMonth,
  paymentStatus,
  isDue,
  status,
} from './model';
import type { Register } from './commitments';

export function ExpenseDashboard({
  data,
  rows,
  today,
  month,
  base,
  show,
}: {
  data: Register;
  rows: ExpenseItem[];
  today: string;
  month: string;
  base: string;
  show: (id: string) => void;
}) {
  const { caps } = useCompany();
  const start = month + '-01';
  const next = periodMonth(month, 1);
  const end = new Date(new Date(next + '-01T00:00:00Z').getTime() - 86400000)
    .toISOString()
    .slice(0, 10);
  const to = end > today ? today : end;
  const readSales =
    start <= to &&
    caps.permissions.includes('travel.reporting.read') &&
    caps.permissions.includes('travel.ticketing.read') &&
    allowsSection(caps.sectionAccess, '/ticketing');
  const sales = useCompanyQuery<TicketDashboard>(
    'travel/ticketing/reports/dashboard',
    { from: start, to, asOf: to },
    readSales,
  );
  const paid = sum(rows, (i) => i.paid);
  const last = periodMonth(month, -1);
  const previous = sum(
    data.items.filter((i) => i.status === 'open' && i.due.startsWith(last)),
    (i) => i.paid,
  );
  const due = data.items.filter(isDue);
  const rising = insights(data.items, today);
  const revenue = readSales && sales.data?.complete ? sales.data.sales.amount : null;
  const top = new Map<string, ReturnType<typeof dec>>();
  for (const item of rows)
    top.set(item.rule.category, (top.get(item.rule.category) ?? dec('0')).plus(item.amount));
  const ranked = [...top].sort((a, b) => b[1].cmp(a[1])).slice(0, 5);
  const committed = sum(rows, (i) => i.amount);
  return (
    <>
      <Panel
        title="Cash planning"
        aside={
          <WorkspaceLink className="text-link" href={base + '/expenses?view=Outstanding'}>
            Manage Expenses
          </WorkspaceLink>
        }
      >
        <div className="panel-body expense-kpis">
          {Object.entries(forecasts(data.items, today)).map(([key, tasks]) => (
            <WorkspaceLink key={key} href={base + '/expenses?view=' + encodeURIComponent(key)}>
              <span>{key}</span>
              <b>{exact(sum(tasks).toFixed())}</b>
              <small>
                {tasks.length} {tasks.length === 1 ? 'bill' : 'bills'}
              </small>
            </WorkspaceLink>
          ))}
        </div>
      </Panel>
      <div className="expense-charts">
        <Panel title="Monthly comparison">
          <div className="panel-body expense-bars">
            <div className="expense-heading">
              <span>Paid on bills due in {month}</span>
              <b>{exact(paid.toFixed())}</b>
            </div>
            <div className="expense-heading">
              <span>Paid on bills due in {last}</span>
              <b>{exact(previous.toFixed())}</b>
            </div>
            <div className="expense-heading">
              <span>Change</span>
              <b>
                {previous.isZero()
                  ? '—'
                  : paid.minus(previous).div(previous).times(100).toFixed(1) + '%'}
              </b>
            </div>
            {readSales && (
              <div className="expense-heading">
                <span>Paid bills / ticket sales through {to}</span>
                <b>
                  {revenue && dec(revenue).gt(0)
                    ? paid.div(revenue).times(100).toFixed(1) + '%'
                    : '—'}
                </b>
              </div>
            )}
          </div>
        </Panel>
        <Panel title="Largest commitments">
          <div className="panel-body expense-bars">
            {ranked.map(([cat, v]) => (
              <div key={cat}>
                <div className="expense-heading">
                  <span>{cat}</span>
                  <b>{exact(v.toFixed())}</b>
                </div>
                <div className="expense-track">
                  <i style={{ width: v.div(committed).times(100).toFixed(2) + '%' }} />
                </div>
              </div>
            ))}
            {!ranked.length && <small>No bills due in {month}</small>}
          </div>
        </Panel>
      </div>
      <Panel title="Next to review">
        <div className="panel-body expense-bars">
          {rising.map((s, n) => (
            <strong key={n}>{s}</strong>
          ))}
          {due.slice(0, 6).map((i) => (
            <div key={i.id} className="expense-heading">
              <button
                className="text-link"
                type="button"
                onClick={() => {
                  show(i.id);
                }}
              >
                {i.rule.name} · {i.due}
              </button>
              <span data-expense={status(i, today)} className="expense-badge">
                {paymentStatus(i, today)}
              </span>
              <b>{exact(remaining(i).toFixed())}</b>
            </div>
          ))}
          {!due.length && <small>No outstanding bills</small>}
        </div>
      </Panel>
    </>
  );
}
export function BulkBills({
  rows,
  save,
  busy,
}: {
  rows: ExpenseItem[];
  save: (cmd: ExpenseCommand) => void;
  busy: boolean;
}) {
  const [changes, update] = useState<Record<string, { amount: string; reference: string }>>({});
  const [error, fail] = useState('');
  const editable = rows.filter(
    (i) => i.rule.kind === 'variable' && !i.accrual && !i.confirmed && i.status === 'open',
  );
  if (!editable.length) return null;
  const selected = editable.filter((i) => changes[i.id]?.amount);
  function confirm() {
    const entries = selected.map((i) => ({
      id: i.id,
      version: i.version,
      due: i.due,
      amount: changes[i.id]?.amount ?? '',
      reference: changes[i.id]?.reference ?? '',
      operationId: crypto.randomUUID(),
    }));
    if (entries.length === 0 || entries.length > 30) {
      fail('Select between one and 30 bills.');
      return;
    }
    if (
      entries.some(
        (i) => !/^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/.test(i.amount) || !dec(i.amount).gt(0),
      )
    ) {
      fail('Enter positive amounts with up to four decimal places.');
      return;
    }
    fail('');
    save({ action: 'batch', operationId: crypto.randomUUID(), rows: entries });
  }
  return (
    <details className="exp-bulk">
      <summary>Enter monthly bills · {editable.length} awaiting amounts</summary>
      <div className="expense-scroll">
        <table>
          <thead>
            <tr>
              <th>Expense</th>
              <th>Due</th>
              <th>Estimate</th>
              <th>Actual amount</th>
              <th>Reference</th>
            </tr>
          </thead>
          <tbody>
            {editable.map((i) => {
              const row = changes[i.id] ?? { amount: '', reference: '' };
              return (
                <tr key={i.id}>
                  <td>
                    {i.rule.name} · {i.rule.vendor}
                  </td>
                  <td>{i.due}</td>
                  <td>{exact(i.amount)}</td>
                  <td>
                    <DecimalInput
                      aria-label={'Actual bill ' + i.rule.name + ' ' + i.due}
                      value={row.amount}
                      onChange={(e) => {
                        update({ ...changes, [i.id]: { ...row, amount: e.target.value } });
                      }}
                    />
                  </td>
                  <td>
                    <input
                      aria-label={'Reference ' + i.rule.name + ' ' + i.due}
                      value={row.reference}
                      maxLength={100}
                      onChange={(e) => {
                        update({ ...changes, [i.id]: { ...row, reference: e.target.value } });
                      }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error && <span role="alert">{error}</span>}
      <Button disabled={busy || !selected.length} onClick={confirm}>
        Confirm {selected.length} {selected.length === 1 ? 'bill' : 'bills'}
      </Button>
    </details>
  );
}
export function Library({
  data,
  create,
  archive,
}: {
  data: Register;
  create: ((rule: ExpenseRule) => void) | undefined;
  archive: ((id: string) => void) | undefined;
}) {
  const list = [
    ...data.presets,
    ...data.plans.filter((p) => p.rule.template && p.state !== 'cancelled'),
  ];
  const grouped = new Map<string, Set<string>>();
  for (const { rule: r } of [...data.plans, ...data.presets]) {
    const mappings = grouped.get(r.category) ?? new Set<string>();
    mappings.add(data.accounts.find((a) => a.id === r.accountId)?.name ?? 'Account unavailable');
    grouped.set(r.category, mappings);
  }
  return (
    <div className="expense-charts">
      <Panel title="Reusable templates">
        <div className="panel-body expense-bars">
          {list.map((p) => (
            <div className="expense-heading" key={p.id}>
              <span>
                {p.rule.name} · {exact(p.rule.amount)}
              </span>
              <div className="expense-actions">
                {create && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      create(p.rule);
                    }}
                  >
                    Use template
                  </Button>
                )}
                {archive && data.presets.some((t) => t.id === p.id) && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      if (
                        window.confirm(
                          'Archive this template? Scheduled bills will stay unchanged.',
                        )
                      )
                        archive(p.id);
                    }}
                  >
                    Archive
                  </Button>
                )}
              </div>
            </div>
          ))}
          {!list.length && (
            <small>
              Save a template to reuse a category, supplier and account without scheduling a bill.
            </small>
          )}
        </div>
      </Panel>
      <Panel title="Categories and account mappings">
        <div className="panel-body expense-bars">
          {[...grouped].map(([cat, names]) => (
            <div className="expense-heading" key={cat}>
              <strong>{cat}</strong>
              <span>{[...names].join(', ')}</span>
            </div>
          ))}
          {!grouped.size && (
            <small>Enter your own category when creating an expense or template.</small>
          )}
        </div>
      </Panel>
    </div>
  );
}
