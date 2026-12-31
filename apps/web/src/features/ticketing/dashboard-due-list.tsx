'use client';
import { EmailAction } from '@/features/mail/mail-centre';

import { useState } from 'react';
import { useCompany } from '@/entities/company-session';
import { canSettle, partySettlement } from '../receive-money/options';
import type { DebtAccountBalance, TicketDashboard } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { accountingDay, summaryMoney } from '@/shared/format';
import { Notice, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { CreditBalances, CreditAmount, useCreditIndex } from './party-credits';

type View = 'accounts' | 'branches' | 'counterparties' | 'documents';
type Side = 'receivable' | 'payable';
const sideLabels = { receivable: 'Receivables', payable: 'Payables' } as const;
const sides = ['receivable', 'payable'] as const;
const views = [
  ['accounts', 'Ledger accounts'],
  ['branches', 'Branch balances'],
  ['counterparties', 'Ticket counterparties'],
  ['documents', 'Due documents'],
] as const;
const accountsPerPage = 10;

function reportDates(data: TicketDashboard) {
  return new URLSearchParams({ asOf: data.asOf, from: data.from, to: data.to }).toString();
}

function AccountRows({
  rows,
  title,
  data,
  base,
  side,
}: {
  rows: DebtAccountBalance[];
  title: string;
  data: TicketDashboard;
  base: string;
  side?: Side;
}) {
  const [page, setPage] = useState(0);
  const offset = page * accountsPerPage;
  const pages = Math.ceil(rows.length / accountsPerPage);
  const book = side ? data.debtCoverage[side].book : null;
  return (
    <Panel title={title}>
      {rows.length === 0 ? (
        <p className="ticket-inset muted">No nonzero balances in this group.</p>
      ) : (
        <>
          <div className="table-region" role="region" tabIndex={0} aria-label={title + ' accounts'}>
            <table className="financial-grid">
              <thead>
                <tr>
                  <th scope="col">No.</th>
                  <th scope="col">Account</th>
                  <th scope="col" className="amount">
                    Balance · {data.currency}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(offset, offset + accountsPerPage).map((account, index) => (
                  <tr key={account.id}>
                    <td>{offset + index + 1}</td>
                    <td>
                      <WorkspaceLink
                        className="text-link"
                        href={
                          base +
                          '/general-statement?' +
                          new URLSearchParams({
                            accountId: account.id,
                            from: data.from <= data.asOf ? data.from : data.asOf,
                            to: data.asOf,
                          }).toString()
                        }
                      >
                        {account.name}
                      </WorkspaceLink>
                      <br />
                      <small className="muted">{account.code}</small>
                    </td>
                    <td className="amount">{summaryMoney(account.closing, data.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="pagination" role="group" aria-label={title + ' account pages'}>
              <Button
                variant="outline"
                disabled={page === 0}
                onClick={() => {
                  setPage(page - 1);
                }}
              >
                Previous
              </Button>
              <span aria-live="polite">
                Page {page + 1} of {pages}
              </span>
              <Button
                variant="outline"
                disabled={page + 1 === pages}
                onClick={() => {
                  setPage(page + 1);
                }}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
      {side && (
        <p className="ticket-inset">
          Recorded ledger total{' '}
          <strong>
            {book === null
              ? 'Unavailable'
              : data.currency + ' ' + summaryMoney(book, data.currency)}
          </strong>
        </p>
      )}
    </Panel>
  );
}

function LedgerBalances({ data, base }: { data: TicketDashboard; base: string }) {
  if (data.debtAccounts === null)
    return (
      <Notice title="Ledger balances unavailable" tone="warning">
        Ticket counterparty balances and due documents are available in the other views.
      </Notice>
    );

  const accounts = data.debtAccounts.filter(
    (account) => account.side !== 'conflict' && !/^-?0+(?:\.0+)?$/.test(account.closing),
  );
  const valuations = accounts.filter((account) => account.valuation);
  const coverage = Object.values(data.debtCoverage);
  const conflict = coverage.some((side) => side.numerical === 'classification_conflict');
  return (
    <>
      <p className="ticket-inset muted">
        Recorded trade ledger balances. Due dates are available for identified ticket documents.
        {valuations.length > 0 && ' Ledger totals include the valuation balances shown separately.'}
      </p>
      {conflict && (
        <Notice title="Review ledger classification" tone="warning">
          Accounts with conflicting classifications are listed under Control reconciliation.
        </Notice>
      )}
      {!conflict && coverage.some((side) => !side.configured || side.numerical !== 'matched') && (
        <Notice title="Trade debt coverage requires review" tone="warning">
          Review the control reconciliation for differences or missing configuration.
        </Notice>
      )}
      <div className="split ticket-ranks">
        {sides.map((side) => (
          <AccountRows
            key={side + data.version + data.asOf}
            rows={accounts.filter((account) => account.side === side && !account.valuation)}
            title={sideLabels[side]}
            data={data}
            base={base}
            side={side}
          />
        ))}
      </div>
      {valuations.length > 0 && (
        <AccountRows
          key={data.version + data.asOf}
          rows={valuations}
          title="Valuation accounts"
          data={data}
          base={base}
        />
      )}
    </>
  );
}

function CounterpartyBalances({ data, base }: { data: TicketDashboard; base: string }) {
  const { caps } = useCompany();
  const credit = useCreditIndex();
  const dates = reportDates(data);
  return (
    <div className="split ticket-ranks">
      {sides.map((side) => {
        const report = side === 'receivable' ? 'receivables' : 'payables';
        const label = 'Top ticket ' + report;
        return (
          <Panel
            key={side}
            title={label}
            aside={
              <WorkspaceLink
                className="text-link"
                href={base + '/ticket-dashboard/' + report + '?' + dates}
              >
                View all {report}
              </WorkspaceLink>
            }
          >
            {data[report].length === 0 ? (
              <p className="ticket-inset muted">No outstanding ticket balances as of this date.</p>
            ) : (
              <div className="table-region" role="region" tabIndex={0} aria-label={label}>
                <table className="financial-grid">
                  <thead>
                    <tr>
                      <th scope="col">Counterparty</th>
                      <th scope="col" className="amount">
                        Outstanding · {data.currency}
                      </th>
                      <th scope="col" className="amount">
                        Overdue · {data.currency}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data[report].slice(0, 10).map((row) => (
                      <tr key={row.id}>
                        <td>
                          <WorkspaceLink
                            className="text-link"
                            href={base + '/ticket-dashboard/' + row.id + '?' + dates}
                          >
                            {row.name}
                          </WorkspaceLink>
                          <br />
                          <small className="muted">{row.code}</small>
                          {canSettle(
                            caps.permissions,
                            caps.sectionAccess,
                            report === 'payables',
                          ) && (
                            <div>
                              <WorkspaceLink
                                className="text-link"
                                href={partySettlement(base, row.id, report === 'payables')}
                              >
                                {report === 'payables' ? 'Pay supplier' : 'Receive payment'}
                              </WorkspaceLink>
                            </div>
                          )}
                        </td>
                        <td className="amount">
                          {summaryMoney(row.balance, data.currency)}
                          <CreditAmount
                            base={base}
                            party={row.id}
                            amount={credit.parties.get(row.id)}
                          />
                        </td>
                        <td className="amount">{summaryMoney(row.overdue, data.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        );
      })}
    </div>
  );
}

function DueDocuments({ data, base }: { data: TicketDashboard; base: string }) {
  const { caps } = useCompany();
  return (
    <>
      <p className="ticket-inset muted">Up to 50 open ticket items due on or before this date.</p>
      {data.due.length === 0 ? (
        <p className="ticket-inset muted">No open ticket documents due as of this date.</p>
      ) : (
        <div className="table-region" role="region" tabIndex={0} aria-label="Due ticket documents">
          <table className="financial-grid">
            <thead>
              <tr>
                <th scope="col">Document</th>
                <th scope="col">Counterparty</th>
                <th scope="col">Type</th>
                <th scope="col">Due date</th>
                <th scope="col" className="amount">
                  Remaining · {data.currency}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.due.map((row) => (
                <tr key={row.itemId}>
                  <td>
                    <WorkspaceLink
                      className="text-link"
                      href={base + '/ticketing/' + row.documentId}
                    >
                      {row.documentNumber}
                    </WorkspaceLink>
                    {row.kind === 'receivable' &&
                      canSettle(caps.permissions, caps.sectionAccess, false) && (
                        <div>
                          <WorkspaceLink
                            className="text-link"
                            href={base + '/ticketing/' + row.documentId + '?receive=1'}
                          >
                            Receive payment
                          </WorkspaceLink>
                        </div>
                      )}
                  </td>
                  <td>{row.name}</td>
                  <td>{row.kind === 'receivable' ? 'Receivable' : 'Payable'}</td>
                  <td>{accountingDay(row.dueDate)}</td>
                  <td className="amount">{summaryMoney(row.remaining, data.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function DashboardDueList({ base, data }: { base: string; data: TicketDashboard }) {
  const [view, setView] = useState<View>(
    data.debtAccounts === null ? 'counterparties' : 'accounts',
  );
  return (
    <div className="stack">
      <CreditBalances base={base} />
      <div className="actions panel-actions" role="group" aria-label="Due List view">
        {views.map(([value, label]) => (
          <Button
            key={value}
            aria-pressed={view === value}
            variant={view === value ? 'primary' : 'outline'}
            onClick={() => {
              setView(value);
            }}
          >
            {label}
          </Button>
        ))}
        <span className="muted">
          As of {accountingDay(data.asOf)} · {data.currency}
        </span>
        <EmailAction bulk />
      </div>
      {view === 'branches' && (
        <Panel title="Ledger balances by branch">
          {data.branchDebt ? (
            <div className="table-region">
              <table className="financial-grid">
                <thead>
                  <tr>
                    <th scope="col">Branch</th>
                    <th scope="col" className="amount">
                      Receivables
                    </th>
                    <th scope="col" className="amount">
                      Payables
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.branchDebt.map((row) => (
                    <tr key={row.branchId ?? 'unassigned'}>
                      <th scope="row">{row.name}</th>
                      <td className="amount">{summaryMoney(row.receivable, data.currency)}</td>
                      <td className="amount">{summaryMoney(row.payable, data.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Notice title="Branch ledger balances unavailable" />
          )}
        </Panel>
      )}
      {view === 'accounts' && <LedgerBalances data={data} base={base} />}
      {view === 'counterparties' && <CounterpartyBalances data={data} base={base} />}
      {view === 'documents' && <DueDocuments data={data} base={base} />}
    </div>
  );
}
