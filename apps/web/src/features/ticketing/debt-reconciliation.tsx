'use client';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useRef, useState } from 'react';
import type { TicketDashboard, TicketStatement } from '@erp/contracts';
import { flushSync, createPortal } from 'react-dom';
import { StatementPrint } from './statement-print';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay, exact } from '@/shared/format';
import { Panel } from '@/shared/ui';
import { ticketPath } from './ticketing-data';

const numerical = {
  matched: 'Accounts match',
  difference: 'Differences to review',
  classification_conflict: 'Classification requires review',
  unavailable: 'Unavailable',
};
export function DebtExport({
  report,
  path,
  onFailure,
}: {
  report: TicketDashboard | TicketStatement;
  path: string;
  onFailure: () => void;
}) {
  const { generation, scope, company } = useCompany();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const [printCopy, setPrintCopy] = useState<{
    report: TicketStatement;
    generatedAt: string;
  } | null>(null);
  useEffect(() => {
    const clear = () => {
      setPrintCopy(null);
    };
    window.addEventListener('afterprint', clear);
    return () => {
      window.removeEventListener('afterprint', clear);
    };
  }, []);
  async function download(print = false) {
    if (active.current && !active.current.signal.aborted) return;
    setPrintCopy(null);
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setError('');
    try {
      const dates = { asOf: report.asOf, from: report.from, to: report.to };
      const readPage = <T,>(cursor?: string) =>
        erp<T>(
          generation,
          path,
          scope,
          { ...dates, ...(cursor ? { cursor } : {}) },
          { signal: request.signal },
        );
      const check = (r: TicketDashboard | TicketStatement) => {
        if (
          r.version !== report.version ||
          r.companyId !== report.companyId ||
          r.asOf !== report.asOf ||
          r.currency !== report.currency ||
          r.from !== report.from ||
          r.to !== report.to ||
          ('sideCoverage' in report &&
            (!('sideCoverage' in r) ||
              r.companyNumerical !== report.companyNumerical ||
              r.sideCoverage.book !== report.sideCoverage.book ||
              r.party?.id !== report.party?.id))
        )
          throw Error('Changed report');
      };
      let output;
      if ('debtAccounts' in report) {
        const fresh = await readPage<TicketDashboard>();
        check(fresh);
        if (!fresh.debtAccounts) throw Error('Restricted');
        output = {
          company: company.legalName,
          scope: fresh.scope,
          companyId: fresh.companyId,
          ...dates,
          currency: fresh.currency,
          version: fresh.version,
          coverage: fresh.debtCoverage,
          accounts: fresh.debtAccounts,
        };
      } else {
        const first = await readPage<TicketStatement>();
        check(first);
        const items = [...first.items],
          entries = [...first.entries],
          seen = new Set<string>();
        let cursor = first.nextCursor;
        while (cursor) {
          if (seen.has(cursor)) throw Error('Repeated page');
          seen.add(cursor);
          const next = await readPage<TicketStatement>(cursor);
          check(next);
          items.push(...next.items);
          entries.push(...next.entries);
          cursor = next.nextCursor;
        }
        if (first.nextCursor) check(await readPage<TicketStatement>());
        const complete = { ...first, items, entries, nextCursor: null };
        if (print) {
          if (request.signal.aborted) return;
          flushSync(() => {
            setPrintCopy({ report: complete, generatedAt: new Date().toISOString() });
          });
          window.print();
          return;
        }
        output = { ...complete, company: company.legalName };
      }
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = 'debt-report-' + report.asOf + '.json';
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);
    } catch {
      if (!request.signal.aborted) {
        setPrintCopy(null);
        setError('Report unavailable. Refresh the report and check access.');
        onFailure();
      }
    } finally {
      if (active.current === request) active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <Button disabled={busy} variant="outline" onClick={() => void download()}>
        {busy ? 'Preparing export' : 'Export full report'}
      </Button>
      {'sideCoverage' in report && (
        <Button disabled={busy} variant="outline" onClick={() => void download(true)}>
          {report.party ? 'Print full statement' : 'Print full ranking'}
        </Button>
      )}
      {printCopy &&
        createPortal(
          <StatementPrint
            report={printCopy.report}
            generatedAt={printCopy.generatedAt}
            company={company.legalName}
          />,
          document.body,
        )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function DebtReconciliation({
  data,
  base,
  onFailure,
}: {
  data: TicketDashboard;
  base: string;
  onFailure: () => void;
}) {
  const [page, setPage] = useState(0);
  const accounts = data.debtAccounts;
  return (
    <Panel title="Control reconciliation">
      <p>
        Recorded trade debt through {accountingDay(data.asOf)} · {data.currency}. Ticket balances
        explain part of the book. Company opening balances and other source populations require
        owner verification.
      </p>
      {(['receivable', 'payable'] as const).map((side) => {
        const s = data.debtCoverage[side],
          age = s.ageing;
        return (
          <div key={side} className="ticket-inset">
            <strong>{side === 'receivable' ? 'Customer receivables' : 'Supplier payables'}</strong>
            <p>
              {numerical[s.numerical]} ·{' '}
              {s.configured ? 'Ticket controls configured' : 'Ticket controls incomplete'} · Book{' '}
              {s.book === null ? 'Unavailable' : exact(s.book)} · Ticket outstanding{' '}
              {exact(s.ticket)} · Difference{' '}
              {s.difference === null ? 'Unavailable' : exact(s.difference)}
            </p>
            <details>
              <summary>Ageing of identified ticket items</summary>
              <p>
                Future due {exact(age.notDue)} · Due today {exact(age.dueToday)} · 1–30 days overdue{' '}
                {exact(age.days1To30)} · 31–60 {exact(age.days31To60)} · Over 60 {exact(age.over60)}{' '}
                · Unknown due date {exact(age.unknown)}
              </p>
              <p>
                Uses the due date recorded on each item. Unattributed ledger balances have no
                established party or due date.
              </p>
            </details>
          </div>
        );
      })}
      {accounts === null ? (
        <p>Ledger reconciliation is restricted.</p>
      ) : (
        <>
          <DebtExport
            report={data}
            path={ticketPath + '/reports/dashboard'}
            onFailure={onFailure}
          />
          <div className="table-region" tabIndex={0} aria-label="Trade debt accounts">
            <table>
              <thead>
                <tr>
                  {[
                    'Account',
                    'Population',
                    'Opening',
                    'Debits',
                    'Credits',
                    'Closing book',
                    'Ticket balance',
                    'Other supported',
                    'Unexplained',
                    'Evidence',
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {accounts.slice(page * 10, (page + 1) * 10).map((a) => (
                  <tr key={a.id}>
                    <td>
                      <WorkspaceLink
                        className="text-link"
                        href={
                          base +
                          '/general-statement?' +
                          new URLSearchParams({
                            accountId: a.id,
                            from: data.from,
                            to: data.asOf,
                          }).toString()
                        }
                      >
                        {a.code} · {a.name}
                      </WorkspaceLink>
                      {a.status !== 'active' && ' · ' + a.status}
                    </td>
                    <td>
                      {a.side === 'conflict'
                        ? 'Classification conflict'
                        : a.side === 'receivable'
                          ? 'Customer AR'
                          : 'Supplier AP'}
                      {a.valuation ? ' · Valuation' : ''}
                    </td>
                    {[
                      a.opening,
                      a.debit,
                      a.credit,
                      a.closing,
                      a.ticket,
                      a.otherSupported,
                      a.difference,
                    ].map((n, i) => (
                      <td key={i} className="amount">
                        {n === null ? 'Unclassified' : exact(n)}
                      </td>
                    ))}
                    <td>
                      {a.side === 'conflict'
                        ? 'Review debit-minus-credit balance'
                        : a.matched
                          ? 'Matched'
                          : 'Review difference'}
                      {a.unsupported.length > 0 && (
                        <details>
                          <summary>Journal sources</summary>
                          {a.unsupported.map((x) => (
                            <p key={x.source + '/' + x.documentType}>
                              {x.source} · {x.documentType} · {exact(x.balance)}
                            </p>
                          ))}
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {accounts.length > 10 && (
            <div className="pagination">
              <Button
                disabled={!page}
                onClick={() => {
                  setPage(page - 1);
                }}
              >
                Previous accounts
              </Button>
              <span>
                Page {page + 1} of {Math.ceil(accounts.length / 10)}
              </span>
              <Button
                disabled={(page + 1) * 10 >= accounts.length}
                onClick={() => {
                  setPage(page + 1);
                }}
              >
                Next accounts
              </Button>
            </div>
          )}
          <p>
            Customer book balances use debit less credit. Supplier balances use credit less debit.
            Negative customer balances and supplier debit balances retain their signs. Valuations
            are listed separately. Classification conflicts are excluded from side totals.
          </p>
        </>
      )}
    </Panel>
  );
}
