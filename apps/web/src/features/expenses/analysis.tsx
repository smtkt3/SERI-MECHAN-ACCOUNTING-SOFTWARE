import { parseFinancialDecimal as dec } from '@erp/financial-math';
import type { ExpenseItem, AccountLedgerReport } from '@erp/contracts';
import { useCompanyQuery } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { exact } from '@/shared/format';
import { Panel } from '@/shared/ui';
import { insights, plus, sum, remaining } from './model';
import type { Register } from './commitments';

function Bars({ title, values }: { title: string; values: Map<string, ReturnType<typeof dec>> }) {
  const peak = [...values.values()].reduce((max, v) => (v.gt(max) ? v : max), dec('0'));
  return (
    <Panel title={title}>
      <div className="panel-body expense-bars">
        {values.size === 0 && <span>No scheduled expenses</span>}
        {[...values.entries()].map(([label, v]) => (
          <div key={label}>
            <div className="expense-heading">
              <span>{label}</span>
              <b>{exact(v.toFixed())}</b>
            </div>
            <div className="expense-track">
              <i
                style={{ width: (peak.isZero() ? '0' : v.div(peak).times(100).toFixed(2)) + '%' }}
              />
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
function balanceText(amount: string, expected: ReturnType<typeof dec>) {
  return dec(amount).lt(expected)
    ? 'Short by ' + exact(expected.minus(amount).toFixed())
    : 'Available ' + exact(amount);
}
function Balance({
  name,
  id,
  items,
  today,
}: {
  name: string;
  id: string;
  items: ExpenseItem[];
  today: string;
}) {
  const result = useCompanyQuery<AccountLedgerReport>(ledgerPath + '/account', {
    accountId: id,
    from: today,
    to: today,
    limit: '1',
  });
  const required = sum(items);
  const cash = result.data?.totals.closing;
  return (
    <div className="expense-heading">
      <span>{name} · Due through next 30 days</span>
      <b>{exact(required.toFixed())}</b>
      <span>
        {cash ? balanceText(cash, required) : result.error ? 'Balance unavailable' : 'Checking…'}
      </span>
    </div>
  );
}
export function Analysis({
  data,
  rows,
  month,
  today,
}: {
  data: Register;
  rows: ExpenseItem[];
  month: string;
  today: string;
}) {
  const active = data.items.filter((i) => i.status === 'open');
  const group = (by: (i: ExpenseItem) => string, source = rows) => {
    const out = new Map<string, ReturnType<typeof dec>>();
    for (const i of source) {
      const k = by(i);
      out.set(k, (out.get(k) ?? dec('0')).plus(i.amount));
    }
    return out;
  };
  const byBranch = new Map<string, ReturnType<typeof dec>>();
  for (const row of rows) {
    const allocations = row.rule.allocation;
    for (const a of allocations.length ? allocations : [{ branchId: '', percent: '100' }]) {
      const name = a.branchId
        ? (data.branches.find((b) => b.id === a.branchId)?.name ?? 'Former branch')
        : 'Company-wide';
      byBranch.set(
        name,
        (byBranch.get(name) ?? dec('0')).plus(dec(row.amount).times(a.percent).div(100)),
      );
    }
  }
  const assigned = active.filter(
    (i) => i.rule.fundingId && i.due <= plus(today, 30) && remaining(i).gt(0),
  );
  const alerts = insights(active, today);
  const trends = group(
    (i) => i.due.slice(0, 7),
    active.filter((i) => i.due.startsWith(month.slice(0, 4))),
  );
  return (
    <>
      <div className="expense-charts">
        <Bars title={'Monthly commitments · ' + month.slice(0, 4)} values={trends} />
        <Bars title="By category" values={group((i) => i.rule.category)} />
        <Bars title="By branch · allocated" values={byBranch} />
        <Bars title="By expense type" values={group((i) => i.rule.kind)} />
      </div>
      <Panel title="Budget and payments">
        <div className="expense-scroll">
          <table>
            <thead>
              <tr>
                <th>Expense</th>
                <th>Budget</th>
                <th>Scheduled</th>
                <th>Confirmed bills</th>
                <th>Budget left</th>
                <th>Posted payments</th>
                <th>Outstanding</th>
              </tr>
            </thead>
            <tbody>
              {data.plans.map((p) => {
                const items = rows.filter((i) => i.planId === p.id);
                if (!items.length) return null;
                const budget = dec(items.at(-1)?.rule.budget ?? '0'),
                  total = sum(items, (i) => i.amount),
                  actual = sum(
                    items.filter((i) => i.confirmed),
                    (i) => i.amount,
                  );
                return (
                  <tr key={p.id}>
                    <td>{p.rule.name}</td>
                    <td>{budget.isZero() ? '—' : exact(budget.toFixed())}</td>
                    <td>
                      {exact(total.toFixed())}
                      {budget.gt(0) && total.gt(budget) && <strong> · Over budget</strong>}
                    </td>
                    <td>{exact(actual.toFixed())}</td>
                    <td>{budget.gt(0) ? exact(budget.minus(actual).toFixed()) : '—'}</td>
                    <td>{exact(sum(items, (i) => i.paid).toFixed())}</td>
                    <td>{exact(sum(items).toFixed())}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title="Payment outlook">
        <div className="panel-body expense-bars">
          {data.accounts
            .filter((a) => a.cash && assigned.some((i) => i.rule.fundingId === a.id))
            .map((a) => (
              <Balance
                key={a.id}
                name={a.name}
                id={a.id}
                items={assigned.filter((i) => i.rule.fundingId === a.id)}
                today={today}
              />
            ))}
          {alerts.map((s, n) => (
            <p key={n}>{s}</p>
          ))}
          {!alerts.length && !assigned.length && (
            <small>No upcoming account commitments or unusual bills.</small>
          )}
        </div>
      </Panel>
    </>
  );
}
