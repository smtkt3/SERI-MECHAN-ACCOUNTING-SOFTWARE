'use client';
import { edition } from '@/shared/edition';

import { useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ChartNoAxesCombined,
  CircleDollarSign,
  HandCoins,
  ListChecks,
  ReceiptText,
  RotateCcw,
  Ticket,
} from 'lucide-react';
import { Button } from '@erp/ui/button';
import { DashboardSalesCharts } from '@/features/ticketing/dashboard-sales-insights';
import { TicketIssuanceTables } from '@/features/ticketing/ticket-issuance-tables';
import { accountingDay, summaryMoney } from '@/shared/format';
import {
  sampleCurrency,
  sampleDate,
  sampleDue,
  sampleIssueDates,
  sampleReceipts,
  sampleRefunds,
  sampleSalesInsights,
  sampleTicketSummary,
  sampleTotals,
  type SampleReceipt,
} from './sample-travel';
import './client-walkthrough.css';

const sections = [
  { name: 'Sales overview', icon: ChartNoAxesCombined },
  { name: 'Ticket Summary', icon: Ticket },
  { name: 'Split payments', icon: ReceiptText },
  { name: 'Refunds', icon: RotateCcw },
  { name: 'Due List', icon: ListChecks },
] as const;
type Section = (typeof sections)[number]['name'];

const amount = (value: string) => summaryMoney(value, sampleCurrency);
const money = (value: string) => edition.moneyPrefix + amount(value);
const customer = (row: SampleReceipt) => row.agent ?? 'Walk-in customer';

function ReportTable({ headers, children }: { headers: readonly string[]; children: ReactNode }) {
  return (
    <div className="demo-table" tabIndex={0} aria-label="Report table">
      <table>
        <thead>
          <tr>
            {headers.map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function ReceiptDetails({ receipt }: { receipt: SampleReceipt }) {
  return (
    <section className="demo-detail" aria-label="Sample receipt details">
      <h3>
        {receipt.reference} · {customer(receipt)}
      </h3>
      <p>
        {accountingDay(receipt.date)} · {receipt.route} · {receipt.airline} · {receipt.staff}
      </p>
      <dl>
        <div>
          <dt>Sale</dt>
          <dd>{money(receipt.sale)}</dd>
        </div>
        <div>
          <dt>Paid</dt>
          <dd>{money(receipt.received)}</dd>
        </div>
        {receipt.refund && (
          <div>
            <dt>Refund credit</dt>
            <dd>{money(receipt.refund.credit)}</dd>
          </div>
        )}
        <div>
          <dt>Due</dt>
          <dd>{money(receipt.due)}</dd>
        </div>
      </dl>
    </section>
  );
}

export function ClientWalkthrough({ endWalkthrough }: { endWalkthrough: () => Promise<void> }) {
  const [view, setView] = useState<Section>('Sales overview');
  const [issueDate, setIssueDate] = useState(sampleDate);
  const [selected, setSelected] = useState<SampleReceipt>();
  const summary = sampleTicketSummary(issueDate);
  const isPayments = view === 'Split payments';
  const rows = isPayments ? sampleReceipts : sampleDue;

  return (
    <main className="client-walkthrough">
      <header className="demo-header">
        <div>
          <span className="demo-label">Read-only client demo</span>
          <h1>Seri Mechan Travel</h1>
          <p>
            Sample activity through {accountingDay(sampleDate)} · {sampleCurrency}
          </p>
        </div>
        <form action={endWalkthrough}>
          <Button type="submit" variant="outline">
            <ArrowLeft size={16} aria-hidden="true" /> End walkthrough
          </Button>
        </form>
      </header>

      <dl className="demo-metrics" aria-label="Sample year-to-date totals">
        {[
          {
            label: 'Tickets issued',
            value: sampleTotals.tickets.toLocaleString(edition.locale),
            icon: Ticket,
          },
          { label: 'Ticket sales', value: money(sampleTotals.sales), icon: ChartNoAxesCombined },
          { label: 'Payments received', value: money(sampleTotals.received), icon: HandCoins },
          { label: 'Refund credits', value: money(sampleTotals.refunds), icon: RotateCcw },
          { label: 'Receivables due', value: money(sampleTotals.due), icon: CircleDollarSign },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <dt>
              <Icon size={17} aria-hidden="true" /> {label}
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <nav className="demo-views" aria-label="Demo dashboard views">
        {sections.map(({ name, icon: Icon }) => (
          <Button
            key={name}
            variant={name === view ? 'primary' : 'outline'}
            aria-pressed={name === view}
            onClick={() => {
              setView(name);
              setSelected(undefined);
            }}
          >
            <Icon size={16} aria-hidden="true" /> {name}
          </Button>
        ))}
      </nav>

      {view === 'Sales overview' && (
        <DashboardSalesCharts insights={sampleSalesInsights} currency={sampleCurrency} sample />
      )}

      {view === 'Ticket Summary' && (
        <section className="demo-report" aria-labelledby="demo-ticket-summary">
          <div className="demo-report-heading">
            <div>
              <h2 id="demo-ticket-summary">Ticket Summary</h2>
              <p aria-live="polite">
                {summary.total} tickets issued · {accountingDay(summary.date)}
              </p>
            </div>
            <label className="demo-date">
              Issue date
              <select
                value={issueDate}
                onChange={(event) => {
                  setIssueDate(event.target.value);
                }}
              >
                {sampleIssueDates.map((date) => (
                  <option key={date} value={date}>
                    {accountingDay(date)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="demo-issuance">
            <TicketIssuanceTables data={summary} />
          </div>
        </section>
      )}

      {view === 'Refunds' && (
        <section className="demo-report" aria-labelledby="demo-refunds">
          <div className="demo-report-heading">
            <div>
              <h2 id="demo-refunds">Refunds</h2>
              <p>
                Refund credits reduce any open due first. The remainder goes back to the customer.
              </p>
            </div>
          </div>
          <ReportTable
            headers={[
              'Refund',
              'Sale receipt',
              'Type',
              'Gross refund',
              'Airline penalty',
              'Paid by',
              'Agency fee',
              'Customer credit',
              'Applied to due',
              'Paid back',
              'Payout method',
            ]}
          >
            {sampleRefunds.map((refund) => (
              <tr key={refund.reference}>
                <th scope="row">{refund.reference}</th>
                <td>{refund.saleReference}</td>
                <td>{refund.scope}</td>
                <td>{amount(refund.gross)}</td>
                <td>{amount(refund.penalty)}</td>
                <td>{refund.bearer}</td>
                <td>{amount(refund.fee)}</td>
                <td>{amount(refund.credit)}</td>
                <td>{amount(refund.applied)}</td>
                <td>{amount(refund.payout)}</td>
                <td>{refund.method}</td>
              </tr>
            ))}
          </ReportTable>
        </section>
      )}

      {(isPayments || view === 'Due List') && (
        <section className="demo-report" aria-labelledby="demo-receipts">
          <div className="demo-report-heading">
            <div>
              <h2 id="demo-receipts">{view}</h2>
              <p>
                {isPayments
                  ? 'Original cash and bank collections per receipt.'
                  : 'Outstanding balances after collections and refund credits.'}
              </p>
            </div>
          </div>
          <ReportTable
            headers={[
              'Receipt',
              'Agent / customer',
              ...(isPayments
                ? [
                    'Cash (' + sampleCurrency + ')',
                    'Bank (' + sampleCurrency + ')',
                    'Received (' + sampleCurrency + ')',
                  ]
                : [
                    'Selling (' + sampleCurrency + ')',
                    'Received (' + sampleCurrency + ')',
                    'Refund applied (' + sampleCurrency + ')',
                    'Due (' + sampleCurrency + ')',
                  ]),
            ]}
          >
            {rows.map((receipt) => (
              <tr key={receipt.reference}>
                <th scope="row">
                  <button
                    type="button"
                    className="text-button"
                    aria-pressed={selected?.reference === receipt.reference}
                    onClick={() => {
                      setSelected(receipt);
                    }}
                  >
                    {receipt.reference}
                  </button>
                </th>
                <td>{customer(receipt)}</td>
                {isPayments ? (
                  <>
                    <td>{amount(receipt.cash)}</td>
                    <td>{amount(receipt.bank)}</td>
                    <td>{amount(receipt.received)}</td>
                  </>
                ) : (
                  <>
                    <td>{amount(receipt.sale)}</td>
                    <td>{amount(receipt.received)}</td>
                    <td>{amount(receipt.refund?.applied ?? '0')}</td>
                    <td>{amount(receipt.due)}</td>
                  </>
                )}
              </tr>
            ))}
          </ReportTable>
          {selected && <ReceiptDetails receipt={selected} />}
        </section>
      )}
    </main>
  );
}
