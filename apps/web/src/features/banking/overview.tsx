'use client';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { LedgerPrintPaper } from '../reports/ledger-print-documents';
import { allowed, cashAmount, cashTotal } from '../business-controls/model';
import {
  allowsSection,
  type ControlResult,
  type LedgerManagementReport,
  type ChequeKind,
  type ChequeRegister,
  type CardRegister,
} from '@erp/contracts';
import { ArrowUpRight, RefreshCw, Landmark, Wallet } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { DateInput } from '@/shared/date-input';
import { localDay, accountingDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { balances, pendingCards } from './balances';
import './overview.css';

const exact = cashAmount;
export function BankingOverview({
  base,
  records,
  synthetic,
}: {
  base: string;
  records: boolean;
  synthetic: boolean;
}) {
  const { company, caps, timezone } = useCompany();
  const [day, choose] = useState('');
  const date = day || localDay(timezone);
  const access = caps.sectionAccess;
  const show = (path: string) => allowsSection(access, path);
  const permitted =
    show('/cash-book') &&
    (!access || (access.scope !== 'own' && access.privateFields.includes('bankBalance')));
  const cash = useCompanyQuery<LedgerManagementReport>(
    'accounting/ledger/management',
    { view: 'cash-book', from: date, to: date, limit: '1' },
    permitted,
    () => 30000,
  );
  const cardRead =
    permitted &&
    records &&
    show('/ticketing/new-receipt') &&
    caps.permissions.includes('travel.ticketing.collect');
  const cards = useCompanyQuery<CardRegister>('travel/ticketing/cards', {}, cardRead, () => 30000);
  const current = localDay(timezone);
  const canClose = permitted && records && allowed(caps, 'daily-cash') && date <= current;
  const closing = useCompanyQuery<ControlResult>(
    'business/controls/daily-cash',
    { asOf: date },
    canClose,
    () => 30000,
  );
  const snapshot = canClose && closing.data?.area === 'daily-cash' ? closing.data.rows : undefined;
  const position = cash.data && balances(cash.data);
  const card = cards.data && pendingCards(cards.data);
  const book = base + '/cash-book?from=' + date + '&to=' + date;
  const [term, search] = useState('');
  const [paper, setPaper] = useState<LedgerManagementReport>();
  const [printError, setPrintError] = useState(false);
  const [printing, setPrinting] = useState(false);
  const branch =
    caps.branchView?.choices.find((b) => b.id === caps.branchView?.id)?.name ??
    (caps.branchView?.id ? 'Selected branch' : 'All branches');
  const printAllowed = permitted && allowsSection(access, '/cash-book', 'print');
  const canMatch = show('/bank-review') && allowsSection(access, '/bank-review', 'print');
  const unmatched = cash.data?.groups.reduce((n, g) => n + (g.unmatchedBankLines ?? 0), 0) ?? 0;
  async function print() {
    if (!printAllowed || printing || !position) return;
    setPrinting(true);
    setPrintError(false);
    try {
      const result = await cash.refetch({ throwOnError: true });
      const data = result.data;
      if (
        data?.from !== date ||
        data.to !== date ||
        data.baseCurrency !== company.baseCurrency ||
        !balances(data)
      )
        throw Error('Balance checks failed');
      flushSync(() => {
        setPaper(data);
      });
      const printRoot = document.querySelector('.bank-overview [data-report-export]');
      if (!printRoot) throw Error('Print view no longer open');
      await printRoot.querySelector<HTMLImageElement>('.statement-logo img')?.decode();
      if (printRoot.isConnected) window.print();
    } catch {
      setPrintError(true);
    } finally {
      setPaper(undefined);
      setPrinting(false);
    }
  }
  const accounts =
    cash.data?.groups.filter((x) =>
      (x.code + ' ' + x.name).toLowerCase().includes(term.trim().toLowerCase()),
    ) ?? [];
  if (!permitted) return <Notice title="Banking access required" />;
  return (
    <div className="stack bank-overview">
      <PageHeading
        title="Banking Overview"
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          <div className="actions">
            <DateInput
              disabled={printing}
              type="date"
              aria-label="Banking date"
              value={date}
              onChange={(e) => {
                choose(e.target.value);
              }}
            />
            <Button
              variant="outline"
              onClick={() => {
                void cash.refetch();
                if (cardRead) void cards.refetch();
                if (canClose) void closing.refetch();
              }}
            >
              <RefreshCw size={15} />
              Refresh
            </Button>
            {printAllowed && (
              <Button disabled={!position || printing || !!cash.error} onClick={() => void print()}>
                Print / PDF
              </Button>
            )}
          </div>
        }
      />
      {printError && <Notice title="Could not verify this report. Refresh and try again." />}
      {paper && printAllowed && (
        <LedgerPrintPaper
          landscape
          title="Banking Overview"
          legalName={company.legalName}
          synthetic={synthetic}
          currency={company.baseCurrency}
          subtitle={branch + ' · ' + accountingDay(paper.to) + ' · All cash and bank accounts'}
        >
          <table className="statement-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Opening</th>
                <th>Received</th>
                <th>Paid</th>
                <th>Corrections</th>
                <th>Closing</th>
                {canMatch && paper.groups.some((a) => a.unmatchedBankLines !== undefined) && (
                  <th>Unmatched</th>
                )}
              </tr>
            </thead>
            <tbody>
              {paper.groups.map((a) => (
                <tr key={a.accountId}>
                  <th scope="row">
                    {a.code} · {a.name}
                  </th>
                  {[a.opening, a.debit, a.credit, a.adjustment, a.closing].map((v, i) => (
                    <td key={i}>{exact(v)}</td>
                  ))}
                  {canMatch && paper.groups.some((x) => x.unmatchedBankLines !== undefined) && (
                    <td>{a.unmatchedBankLines ?? '—'}</td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td>{cashTotal(paper.groups.map((a) => a.opening))}</td>
                {[
                  paper.totals.received,
                  paper.totals.paid,
                  paper.totals.adjustment,
                  paper.cashClosing ?? '0',
                ].map((v, i) => (
                  <td key={i}>{exact(v)}</td>
                ))}
                {canMatch && paper.groups.some((a) => a.unmatchedBankLines !== undefined) && (
                  <td>{paper.groups.reduce((n, g) => n + (g.unmatchedBankLines ?? 0), 0)}</td>
                )}
              </tr>
            </tfoot>
          </table>
          <div className="statement-notes">
            <p>Internal transfers appear on both sides. Corrections are shown separately.</p>
            <p>Ledger version {paper.ledgerVersion}</p>
          </div>
        </LedgerPrintPaper>
      )}
      {cash.error ? (
        <Failure error={cash.error} />
      ) : cash.data && position ? (
        <>
          <div className="bo-metrics">
            {(
              [
                ['Bank balance', position.bank],
                ['Cash in hand', position.cash],
                ['Received', cash.data.totals.received],
                ['Paid', cash.data.totals.paid],
                ['Corrections', cash.data.totals.adjustment],
              ] as const
            ).map(([label, value]) => (
              <WorkspaceLink href={book} key={label}>
                <span>
                  {label}
                  <ArrowUpRight size={14} />
                </span>
                <strong>{exact(value)}</strong>
              </WorkspaceLink>
            ))}
          </div>
          {unmatched > 0 && (
            <div className="bo-alert" role="status">
              {unmatched} bank {unmatched === 1 ? 'movement needs' : 'movements need'} matching for{' '}
              {accountingDay(date)}. Choose an unmatched count below to review the statement.
            </div>
          )}
          <Panel
            title={'Cash and bank accounts · ' + accountingDay(date)}
            aside={
              <input
                type="search"
                aria-label="Filter accounts"
                placeholder="Account name or code"
                value={term}
                onChange={(e) => {
                  search(e.target.value);
                }}
              />
            }
          >
            <div className="bo-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Opening</th>
                    <th>Received</th>
                    <th>Paid</th>
                    <th>Corrections</th>
                    <th>Closing</th>
                    {cash.data.groups.some((a) => a.unmatchedBankLines !== undefined) && (
                      <th>Unmatched</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((a) => (
                    <tr key={a.accountId}>
                      <td>
                        <WorkspaceLink
                          className="text-link"
                          href={book + '&accountId=' + a.accountId}
                        >
                          {a.cashKind === 'bank' ? <Landmark size={15} /> : <Wallet size={15} />}{' '}
                          {a.code} · {a.name}
                        </WorkspaceLink>
                      </td>
                      {[a.opening, a.debit, a.credit, a.adjustment, a.closing].map((v, i) => (
                        <td key={i}>{exact(v)}</td>
                      ))}
                      {cash.data.groups.some((x) => x.unmatchedBankLines !== undefined) && (
                        <td>
                          {a.unmatchedBankLines === undefined ? (
                            '—'
                          ) : (
                            <WorkspaceLink
                              className="text-link"
                              href={
                                base +
                                '/bank-review?accountId=' +
                                a.accountId +
                                '&from=' +
                                date +
                                '&to=' +
                                date
                              }
                            >
                              {a.unmatchedBankLines}
                            </WorkspaceLink>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!accounts.length && <p className="panel-body">No matching accounts.</p>}
            <div className="bo-foot">
              <span>Daily movements include both sides of internal transfers.</span>
              {show('/contra-vouchers') && (
                <WorkspaceLink className="text-link" href={base + '/contra-vouchers'}>
                  Transfer register
                </WorkspaceLink>
              )}
              <WorkspaceLink className="text-link" href={book}>
                All accounts · {company.baseCurrency} {exact(cash.data.cashClosing ?? '0')}
              </WorkspaceLink>
            </div>
          </Panel>
        </>
      ) : (
        <Notice
          title={
            cash.data
              ? 'Account totals could not be verified. Refresh before relying on this view.'
              : 'Loading balances…'
          }
        />
      )}
      {canClose && closing.error ? (
        <Failure error={closing.error} />
      ) : (
        snapshot && (
          <Panel title={'Daily Cash Closing · ' + accountingDay(date)}>
            <div className="bo-metrics">
              {(
                [
                  ['Awaiting count', snapshot.filter((r) => r.counted === null).length],
                  [
                    'Shortages',
                    cashTotal(
                      snapshot.flatMap((r) =>
                        r.variance?.startsWith('-') ? [r.variance.slice(1)] : [],
                      ),
                    ),
                  ],
                  [
                    'Excesses',
                    cashTotal(
                      snapshot.flatMap((r) =>
                        r.variance && !r.variance.startsWith('-') ? [r.variance] : [],
                      ),
                    ),
                  ],
                ] as const
              ).map(([label, value]) => (
                <WorkspaceLink key={label} href={base + '/daily-cash?asOf=' + date}>
                  <span>
                    {label}
                    <ArrowUpRight size={14} />
                  </span>
                  <strong>{value}</strong>
                </WorkspaceLink>
              ))}
            </div>
          </Panel>
        )
      )}
      {records && (
        <div className="bo-metrics">
          {(['receive', 'deposit', 'payment'] as const)
            .filter((k) => show('/cheque-' + k))
            .map((k) => (
              <ChequeAttention key={k} base={base} kind={k} />
            ))}
        </div>
      )}
      {cardRead &&
        (cards.error ? (
          <Failure error={cards.error} />
        ) : (
          card && (
            <Panel title="Card collections · current status">
              <div className="bo-metrics">
                {(
                  [
                    ['Awaiting bank payout', exact(card.gross)],
                    ['Overdue', card.overdue],
                    ['In dispute', card.disputes],
                    ['Card fees today', exact(card.fees)],
                  ] as const
                ).map(([label, value]) => (
                  <WorkspaceLink key={label} href={base + '/card-settlements'}>
                    <span>
                      {label}
                      <ArrowUpRight size={14} />
                    </span>
                    <strong
                      className={typeof value === 'number' && value ? 'bo-warning' : undefined}
                    >
                      {value}
                    </strong>
                  </WorkspaceLink>
                ))}
              </div>
            </Panel>
          )
        ))}
    </div>
  );
}
function ChequeAttention({ base, kind }: { base: string; kind: ChequeKind }) {
  const query = useCompanyQuery<ChequeRegister>('finance/cheques/search', {}, true, () => 60000, {
    kind,
  });
  const summary = query.data?.summary;
  const title = {
    receive: 'Awaiting deposit',
    deposit: 'Deposits awaiting clearance',
    payment: 'Outstanding issued cheques',
  }[kind];
  return (
    <WorkspaceLink href={base + '/cheque-' + kind + '?history=1'}>
      <span>
        {title}
        <ArrowUpRight size={14} />
      </span>
      {query.error ? (
        <strong>Review unavailable</strong>
      ) : summary ? (
        <>
          <strong>{summary.outstanding}</strong>
          <small className={summary.overdue || summary.bounced ? 'bo-warning' : undefined}>
            {summary.overdue} overdue · {summary.bounced} bounced
          </small>
        </>
      ) : (
        <small>{query.isPending ? 'Loading…' : 'View register'}</small>
      )}
    </WorkspaceLink>
  );
}
