'use client';
import Link from 'next/link';
import { href } from './routes';
import { useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  ChartNoAxesCombined,
  Printer,
  Ticket,
} from 'lucide-react';
import type { DashboardSalesInsights, TicketIssuanceSummary } from '@erp/contracts';
import type { Dashboard, DuePage } from './backend';
import { accountingDay, taka } from './edition';

const colors = ['#067b70', '#608be4', '#f0a461', '#a783d8', '#e67277', '#89a856', '#9daabd'];
const periods = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };
function Print() {
  return (
    <button
      onClick={() => {
        window.print();
      }}
    >
      <Printer size={16} /> Print
    </button>
  );
}
export function Insights({ data }: { data: Dashboard }) {
  const [period, setPeriod] = useState<keyof DashboardSalesInsights>('weekly');
  const [selected, setSelected] = useState('');
  const insight = data.salesInsights[period];
  const bucket =
    insight.buckets.find((b) => b.date === selected) ??
    insight.buckets.findLast((b) => b.tickets > 0) ??
    insight.buckets.at(-1);
  const airlines = insight.airlines;
  const mix = airlines.map(
    (a, i) =>
      (colors[i] ?? '#9daabd') + ' ' + (airlines[i - 1]?.through ?? '0') + '% ' + a.through + '%',
  );
  const stats = [
    { label: 'Sales · YTD', amount: data.sales.amount, icon: ChartNoAxesCombined },
    { label: 'Collections · YTD', amount: data.collections.amount, icon: Banknote },
    { label: 'Receivables', amount: data.customerReceivables, icon: ArrowDownLeft },
    { label: 'Payables', amount: data.outstandingPayables, icon: ArrowUpRight },
  ];
  return (
    <>
      <div className="stats">
        {stats.map(({ label, amount, icon: Icon }, i) => (
          <article className="panel" key={label}>
            <span className={'icon tint' + String(i)}>
              <Icon size={20} />
            </span>
            <div>
              <small>{label}</small>
              <strong>{taka(amount)}</strong>
            </div>
          </article>
        ))}
      </div>
      <div className="tools shortcuts">
        {[
          ['receipt', 'Receipt'],
          ['tickets', 'Ticket summary'],
          ['receipt-voucher', 'Split payments'],
          ['refund', 'Refunds'],
          ['due', 'Due list'],
          ['tax-invoices', 'VAT invoice'],
        ].map(([id, title]) => (
          <Link key={id} prefetch={false} href={href(id ?? 'overview', data.asOf)}>
            {title}
          </Link>
        ))}
      </div>
      <div className="subhead">
        <div>
          <h2>Ticket sales</h2>
          <p>
            {accountingDay(insight.from)} – {accountingDay(insight.to)}
          </p>
        </div>
        <div className="switch">
          {(Object.keys(periods) as (keyof DashboardSalesInsights)[]).map((key) => (
            <button
              key={key}
              aria-pressed={key === period}
              onClick={() => {
                setPeriod(key);
                setSelected('');
              }}
            >
              {periods[key]}
            </button>
          ))}
        </div>
      </div>
      <div className="charts">
        <article className="panel">
          <div className="line">
            <div>
              <small>Sales before refunds</small>
              <h2>{taka(insight.amount)}</h2>
            </div>
            <span>
              <Ticket size={15} />
              {insight.tickets} tickets
            </span>
          </div>
          <div className="graph">
            {insight.buckets.map((b, i) => {
              const label = new Date(b.date + 'T00:00Z').toLocaleDateString('en-BD', {
                timeZone: 'UTC',
                ...(period === 'yearly'
                  ? { month: 'short' }
                  : period === 'weekly'
                    ? { weekday: 'short' }
                    : { day: 'numeric' }),
              });
              return (
                <button
                  key={b.date}
                  aria-label={
                    accountingDay(b.date) +
                    ' ' +
                    taka(b.amount) +
                    ' ' +
                    String(b.tickets) +
                    ' tickets'
                  }
                  aria-pressed={b === bucket}
                  onClick={() => {
                    setSelected(b.date);
                  }}
                  onFocus={() => {
                    setSelected(b.date);
                  }}
                  onPointerEnter={() => {
                    setSelected(b.date);
                  }}
                >
                  <i style={{ height: b.height + '%' }} />
                  <small>{period === 'monthly' && i % 5 !== 0 ? '' : label}</small>
                </button>
              );
            })}
          </div>
          <p className="caption">
            {bucket && (
              <>
                {accountingDay(bucket.date)} · {taka(bucket.amount)} · {bucket.tickets} tickets
              </>
            )}
          </p>
        </article>
        <article className="panel">
          <h3>Airline sales mix</h3>
          <div className="mix">
            <div
              className="ring"
              style={{
                background: mix.length ? 'conic-gradient(' + mix.join(',') + ')' : undefined,
              }}
            >
              <div>
                <b>{airlines[0]?.share ?? '0'}%</b>
                <small>{airlines[0]?.label ?? 'Sales'}</small>
              </div>
            </div>
            <div className="legend">
              {airlines.length ? (
                airlines.map((a, i) => (
                  <div key={i}>
                    <i style={{ background: colors[i] }} />
                    {a.label}
                    <b>{a.share}%</b>
                  </div>
                ))
              ) : (
                <div>
                  <i />
                  No sales<b>0%</b>
                </div>
              )}
            </div>
          </div>
        </article>
      </div>
      <div className="rankings">
        {(['agents', 'staff'] as const).map((kind) => (
          <article key={kind} className="panel">
            <h3>{kind === 'agents' ? 'Top B2B agents' : 'Top issuing staff'}</h3>
            {insight[kind].length ? (
              insight[kind].map((row, i) => (
                <div key={i} className="rank">
                  <div>
                    {row.label}
                    <b>{taka(row.amount)}</b>
                  </div>
                  <div className="track">
                    <i style={{ width: row.share + '%' }} />
                  </div>
                </div>
              ))
            ) : (
              <div className="rank">
                <div>
                  0 tickets<b>{taka('0')}</b>
                </div>
                <div className="track" />
              </div>
            )}
          </article>
        ))}
      </div>
    </>
  );
}
export function Summary({ data }: { data: TicketIssuanceSummary }) {
  return (
    <>
      <div className="subhead">
        <h2>{data.total} tickets issued</h2>
        <Print />
      </div>
      {(['agents', 'staff'] as const).map((key) => (
        <section key={key} className="panel table">
          <h3>{key === 'agents' ? 'Agents and customers' : 'Issuing staff'}</h3>
          <div className="overflow">
            <table>
              <thead>
                <tr>
                  <th>{key === 'agents' ? 'Agent / customer' : 'Staff member'}</th>
                  {data.airlines.map((a) => (
                    <th key={a.code}>{a.code}</th>
                  ))}
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {data[key].map((row, i) => (
                  <tr key={i}>
                    <td>{row.label ?? 'Unassigned'}</td>
                    {data.airlines.map((a) => (
                      <td key={a.code}>
                        {row.airlines.find((v) => v.code === a.code)?.count ?? 0}
                      </td>
                    ))}
                    <td>{row.total}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>Total</th>
                  {data.airlines.map((a) => (
                    <th key={a.code}>{a.count}</th>
                  ))}
                  <th>{data.total}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}
export function Due({
  data,
  items,
  side,
  paged,
}: {
  data: Dashboard;
  items: DuePage;
  side: 'receivables' | 'payables';
  paged: boolean;
}) {
  const base = '/?view=due&date=' + data.asOf + '&side=';
  return (
    <>
      <div className="subhead">
        <div className="switch">
          {(['receivables', 'payables'] as const).map((key) => (
            <a key={key} aria-current={key === side ? 'page' : undefined} href={base + key}>
              {key === 'receivables' ? 'Receivables' : 'Payables'}
            </a>
          ))}
        </div>
        <Print />
      </div>
      <section className="panel table">
        <h3>
          Ticket {side} ·{' '}
          {taka(side === 'receivables' ? data.customerReceivables : data.outstandingPayables)}
        </h3>
        <div className="overflow">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Code</th>
                <th>Overdue</th>
                <th>Balance</th>
              </tr>
            </thead>
            <tbody>
              {items.items.length ? (
                items.items.map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <td>{row.code}</td>
                    <td>{taka(row.overdue)}</td>
                    <td>{taka(row.balance)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4}>No open ticket balances</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <div className="tools">
        {paged && <a href={base + side}>First page</a>}
        {items.nextCursor && (
          <a href={base + side + '&cursor=' + encodeURIComponent(items.nextCursor)}>Next page</a>
        )}
      </div>
    </>
  );
}
