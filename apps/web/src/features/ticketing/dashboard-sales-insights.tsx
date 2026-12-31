'use client';
import { edition } from '@/shared/edition';

import { useState } from 'react';
import { BarChart3 } from 'lucide-react';
import type { DashboardSalesInsights, SalesInsightPeriod } from '@erp/contracts';
import { accountingDay, summaryMoney } from '@/shared/format';
import './dashboard-sales-insights.css';

type Period = keyof DashboardSalesInsights;
type Slice = SalesInsightPeriod['airlines'][number];
const periods = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' } as const;
const colors = ['#285fc5', '#008575', '#a35abc', '#cd741c', '#326f91', '#7b879c', '#a1a8b5'];
const dayLabel = new Intl.DateTimeFormat(edition.locale, {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const monthLabel = new Intl.DateTimeFormat(edition.locale, { month: 'short', timeZone: 'UTC' });
const weekdayLabel = new Intl.DateTimeFormat(edition.locale, { weekday: 'short', timeZone: 'UTC' });
const count = (n: number) => n.toLocaleString(edition.locale);

const ticketCount = (n: number) => count(n) + (n === 1 ? ' ticket' : ' tickets');

function bucketLabel(date: string, period: Period) {
  return (period === 'yearly' ? monthLabel : dayLabel).format(new Date(date + 'T00:00:00Z'));
}

function SalesTrend({
  data,
  period,
  currency,
  sample,
}: {
  data: SalesInsightPeriod;
  period: Period;
  currency: string;
  sample: boolean;
}) {
  const [selected, setSelected] = useState<string>();
  const active =
    data.buckets.find((b) => b.date === selected) ??
    data.buckets.findLast((b) => b.tickets > 0) ??
    data.buckets.at(-1);
  return (
    <article className="insight-card insight-trend">
      <header>
        <h3>Sales trend</h3>
        <span>{period === 'yearly' ? 'By month' : 'By day'}</span>
      </header>
      <div className="insight-readout" aria-live="polite">
        {active && (
          <>
            <span>{bucketLabel(active.date, period)}</span>
            <strong>
              {currency} {summaryMoney(active.amount, currency)}
            </strong>
            <span>{ticketCount(active.tickets)}</span>
          </>
        )}
      </div>
      <div className="insight-plot-scroll">
        <div
          className={data.tickets ? 'insight-plot' : 'insight-plot is-empty'}
          role="group"
          aria-label={sample ? 'Explore sample sales by date' : 'Explore posted sales by date'}
          style={{ minWidth: data.buckets.length * 16 }}
        >
          {data.buckets.map((b, i) => {
            const label = bucketLabel(b.date, period);
            const tick =
              period === 'weekly'
                ? weekdayLabel.format(new Date(b.date + 'T00:00:00Z'))
                : period === 'yearly'
                  ? label
                  : b.date.slice(-2);
            return (
              <button
                type="button"
                key={b.date}
                aria-pressed={active?.date === b.date}
                aria-label={
                  label +
                  ', ' +
                  currency +
                  ' ' +
                  summaryMoney(b.amount, currency) +
                  ', ' +
                  ticketCount(b.tickets)
                }
                onClick={() => {
                  setSelected(b.date);
                }}
                onFocus={() => {
                  setSelected(b.date);
                }}
                onMouseEnter={() => {
                  setSelected(b.date);
                }}
              >
                <span className="insight-bar-track">
                  <i style={{ height: b.height + '%', minHeight: b.tickets ? 2 : 0 }} />
                </span>
                <span className="insight-tick">
                  {period !== 'monthly' || i === 0 || (i + 1) % 5 === 0 ? tick : ''}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </article>
  );
}

function Rankings({
  title,
  rows,
  currency,
  color,
  empty,
}: {
  title: string;
  rows: Slice[];
  currency: string;
  color: string;
  empty: string;
}) {
  return (
    <article className="insight-card">
      <header>
        <h3>{title}</h3>
        <span>Sales · {currency}</span>
      </header>
      {!rows.length ? (
        <div className="insight-empty-rank">
          <span>{empty}</span>
          <strong>{summaryMoney('0', currency)}</strong>
          <div className="insight-empty-track" aria-hidden="true" />
        </div>
      ) : (
        <ol className="insight-ranking">
          {rows.map((row, i) => (
            <li key={i}>
              <span className="insight-rank">{row.category === 'named' ? i + 1 : '—'}</span>
              <div className="insight-rank-body">
                <div>
                  <strong>{row.label}</strong>
                  <b>{summaryMoney(row.amount, currency)}</b>
                </div>
                <div className="insight-meter">
                  <i
                    style={{
                      width: row.share + '%',
                      background: row.category === 'named' ? color : '#8793a8',
                    }}
                  />
                </div>
                <small>
                  {ticketCount(row.tickets)} · {row.share}%
                </small>
              </div>
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

function AirlineMix({ rows, currency }: { rows: Slice[]; currency: string }) {
  let previous = '0';
  const stops = rows.map((row, i) => {
    const start = previous;
    previous = row.through;
    return (colors[i] ?? '#8793a8') + ' ' + start + '% ' + previous + '%';
  });
  const leader = rows.find((row) => row.category === 'named');
  return (
    <article className="insight-card">
      <header>
        <h3>Airline sales mix</h3>
        <span>Share of sales</span>
      </header>
      {!rows.length ? (
        <div className="insight-mix">
          <div className="insight-ring insight-empty-ring" aria-label="0 airlines">
            <div>
              <strong>0</strong>
              <small>airlines</small>
            </div>
          </div>
          <div className="insight-zero-legend">
            <i aria-hidden="true" />
            No sales
          </div>
        </div>
      ) : (
        <div className="insight-mix">
          <div
            className="insight-ring"
            aria-hidden="true"
            style={{
              background:
                stops.length === 1 ? colors[0] : 'conic-gradient(' + stops.join(',') + ')',
            }}
          >
            <div>
              <strong>{leader ? leader.share + '%' : '—'}</strong>
              <small>{leader?.label ?? 'Unrecorded'}</small>
            </div>
          </div>
          <ul className="insight-legend" aria-label="Airline sales by selling value">
            {rows.map((row, i) => (
              <li key={i}>
                <i aria-hidden="true" style={{ background: colors[i] }} />
                <span>{row.label}</span>
                <strong>{row.share}%</strong>
                <small>
                  {currency} {summaryMoney(row.amount, currency)} · {ticketCount(row.tickets)}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}

export function SalesPeriods({
  period,
  setPeriod,
}: {
  period: Period;
  setPeriod: (p: Period) => void;
}) {
  return (
    <div className="insight-periods" role="group" aria-label="Sales period">
      {(Object.keys(periods) as Period[]).map((p) => (
        <button
          type="button"
          key={p}
          aria-pressed={period === p}
          onClick={() => {
            setPeriod(p);
          }}
        >
          {periods[p]}
        </button>
      ))}
    </div>
  );
}

export function SalesAnalytics({
  data,
  currency,
  period,
  sample = false,
}: {
  data: SalesInsightPeriod;
  currency: string;
  period: Period;
  sample?: boolean;
}) {
  return (
    <>
      {' '}
      <dl className="insight-kpis">
        <div>
          <dt>Ticket sales · {currency}</dt>
          <dd>{summaryMoney(data.amount, currency)}</dd>
        </div>
        <div>
          <dt>Tickets sold</dt>
          <dd>{count(data.tickets)}</dd>
          {data.fitTickets !== undefined && data.groupTickets !== undefined && (
            <small>
              FIT {count(data.fitTickets)} · Group {count(data.groupTickets)}
              {data.tickets > data.fitTickets + data.groupTickets &&
                ' · Unclassified ' + count(data.tickets - data.fitTickets - data.groupTickets)}
            </small>
          )}
        </div>
        <div>
          <dt>Average sale per ticket · {currency}</dt>
          <dd>
            {data.tickets === 0
              ? summaryMoney('0', currency)
              : data.average === null
                ? '—'
                : summaryMoney(data.average, currency)}
          </dd>
        </div>
        <div>
          <dt>B2B share of sales</dt>
          <dd>
            {data.tickets === 0 ? '0%' : data.agentShare === null ? '—' : data.agentShare + '%'}
          </dd>
        </div>
      </dl>
      <div className="insight-pair insight-top">
        <SalesTrend
          key={period + data.to}
          data={data}
          period={period}
          currency={currency}
          sample={sample}
        />
        <AirlineMix rows={data.airlines} currency={currency} />
      </div>
    </>
  );
}

export function SalesRankings({ data, currency }: { data: SalesInsightPeriod; currency: string }) {
  return (
    <div className="insight-pair">
      <Rankings
        title="Top B2B agents"
        color="#007e73"
        rows={data.agents}
        currency={currency}
        empty="No ranked agents"
      />
      <Rankings
        title="Top issuing staff"
        color="#9453b6"
        rows={data.staff}
        currency={currency}
        empty="No ranked staff"
      />
    </div>
  );
}

export function DashboardSalesCharts({
  insights,
  currency,
  sample = false,
}: {
  insights: DashboardSalesInsights;
  currency: string;
  sample?: boolean;
}) {
  const [period, setPeriod] = useState<Period>('weekly');
  const data = insights[period];
  return (
    <section className="sales-insights" aria-labelledby="sales-insights-title">
      <div className="insight-heading">
        <div>
          <h2 id="sales-insights-title">
            <BarChart3 size={19} aria-hidden="true" />
            Ticket sales insights
          </h2>
          <p>
            {accountingDay(data.from)} – {accountingDay(data.to)} · {sample ? 'Sample' : 'Posted'}{' '}
            ticket selling value before refunds
          </p>
        </div>
        <SalesPeriods period={period} setPeriod={setPeriod} />
      </div>
      <SalesAnalytics data={data} currency={currency} period={period} sample={sample} />
      <SalesRankings data={data} currency={currency} />
    </section>
  );
}

export function SalesChartPlaceholder({ loading = false }: { loading?: boolean }) {
  return (
    <section className="sales-insights" aria-label="Ticket sales insights" aria-busy={loading}>
      <div className="insight-heading">
        <h2>
          <BarChart3 size={19} aria-hidden="true" />
          Ticket sales insights
        </h2>
        <span role="status">{loading ? 'Loading sales' : 'Sales data unavailable'}</span>
      </div>
      <div className="insight-pair insight-top">
        <article className="insight-card">
          <header>
            <h3>Sales trend</h3>
          </header>
          <div className="insight-plot insight-placeholder-plot" aria-hidden="true" />
        </article>
        <article className="insight-card">
          <header>
            <h3>Airline sales mix</h3>
          </header>
          <div className="insight-mix">
            <div className="insight-ring insight-empty-ring">
              <div>—</div>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
