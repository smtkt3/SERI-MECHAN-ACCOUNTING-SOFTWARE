'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { DebtCoverage, TicketDashboard, TicketStatement } from '@erp/contracts';
import {
  CalendarDays,
  ChartNoAxesColumn,
  ChevronDown,
  CircleHelp,
  Download,
  Info,
  Landmark,
  LockKeyhole,
  Scale,
  Users,
  X,
} from 'lucide-react';
import { flushSync, createPortal } from 'react-dom';
import { StatementPrint } from './statement-print';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay } from '@/shared/format';
import { ageingBands, controlAmount, controlSummary } from './control-report';
import { ControlAccounts } from './control-accounts';
import styles from './control-reconciliation.module.css';
import { ticketPath } from './ticketing-data';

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
      playFeedback('exported');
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
        {'debtAccounts' in report && <Download size={15} aria-hidden="true" />}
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
const titles = { receivable: 'Customer receivables', payable: 'Supplier payables' };
type Side = keyof typeof titles;

function ReconciliationHelp({ inclusion }: { inclusion: TicketDashboard['inclusion'] }) {
  const id = useId();
  return (
    <>
      <button type="button" popoverTarget={id} className={styles.link}>
        <CircleHelp size={15} aria-hidden="true" /> How reconciliation works
      </button>
      <div
        id={id}
        popover="auto"
        className={styles.help}
        role="dialog"
        aria-label="How reconciliation works"
      >
        <div className={styles.heading}>
          <h3>How reconciliation works</h3>
          <button
            type="button"
            popoverTarget={id}
            popoverTargetAction="hide"
            aria-label="Close explanation"
          >
            <X size={18} />
          </button>
        </div>
        <p>
          Customer balances use debits less credits. Supplier balances use credits less debits.
          Negative balances keep their signs. Valuations appear separately.
        </p>
        <p>
          Each difference compares the closing balance with ticket and other supported balances. The
          summary adds the absolute differences across accounts so opposite amounts cannot cancel
          out.
        </p>
        <p>
          Matching amounts can still require review if journal sources disagree. Expand an account
          for evidence. Unclassified accounts are excluded from both sides.
        </p>
        <p>
          Ageing uses recorded ticket due dates. Unattributed ledger balances have no confirmed
          customer, supplier or due date. Hiding zeros keeps accounts with movement or evidence
          visible.
        </p>
        <p>{inclusion}</p>
      </div>
    </>
  );
}

function CoverageBadge({ coverage }: { coverage: DebtCoverage }) {
  const state = coverage.numerical;
  if (state === 'unavailable') return <span className={styles.badge}>Unavailable</span>;
  if (state === 'classification_conflict')
    return (
      <span className={styles.badge} data-tone="warn">
        Unclassified
      </span>
    );
  if (state === 'difference')
    return (
      <span className={styles.badge} data-tone="bad">
        Review
      </span>
    );
  return coverage.configured ? (
    <span className={styles.badge} data-tone="ok">
      Matched
    </span>
  ) : (
    <span className={styles.badge} data-tone="warn">
      Setup incomplete
    </span>
  );
}

function Ageing({
  coverage,
  side,
  currency,
}: {
  coverage: DebtCoverage;
  side: Side;
  currency: string;
}) {
  return (
    <div className={styles.ageing} role="region" aria-label={titles[side] + ' ageing'}>
      <strong>
        {titles[side]} · Ticket ageing ({currency})
      </strong>
      <dl>
        {ageingBands(coverage.ageing).map(({ label, value, width }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {controlAmount(value)}
              <span aria-hidden="true">
                <i style={{ width }} />
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function DebtReconciliation({
  data,
  base,
  onFailure,
  toggle,
}: {
  data: TicketDashboard;
  base: string;
  onFailure: () => void;
  toggle?: ReactNode;
}) {
  const [age, setAge] = useState<Side | null>(null);
  const titleId = useId();
  const accounts = data.debtAccounts;
  const summary = controlSummary(data);
  const { differences, unclassified, gap, review, matched, conflict } = summary;
  const needsReview = differences + unclassified;
  const missing = (['receivable', 'payable'] as const).filter(
    (side) => !data.debtCoverage[side].configured,
  );
  return (
    <section aria-labelledby={titleId} className={styles.control}>
      <div className={styles.header}>
        <div className={styles.heading}>
          <span className={styles.symbol}>
            <Scale size={19} aria-hidden="true" />
          </span>
          <div>
            <h2 id={titleId}>Control Reconciliation</h2>
            <span className={styles.date}>
              <CalendarDays size={13} aria-hidden="true" /> As of {accountingDay(data.asOf)} ·{' '}
              {data.currency}
            </span>
          </div>
        </div>
        <div className={styles.actions}>
          <ReconciliationHelp inclusion={data.inclusion} />
          {accounts !== null && (
            <DebtExport
              report={data}
              path={ticketPath + '/reports/dashboard'}
              onFailure={onFailure}
            />
          )}
          {toggle}
        </div>
      </div>
      <div className={styles.cards}>
        {(['receivable', 'payable'] as const).map((side) => {
          const coverage = data.debtCoverage[side];
          const Icon = side === 'receivable' ? Users : Landmark;
          return (
            <div key={side} className={styles.card}>
              <div className={styles.row}>
                <h3>
                  <Icon size={16} aria-hidden="true" />
                  {titles[side]}
                </h3>
                <CoverageBadge coverage={coverage} />
              </div>
              <div className={styles.figure}>
                <strong>{controlAmount(coverage.book)}</strong>
                <span>Closing balance</span>
              </div>
              <div className={styles.metrics}>
                <span>
                  Ticket balance <b>{controlAmount(coverage.ticket)}</b>
                </span>
                <span>
                  Net difference <b>{controlAmount(coverage.difference)}</b>
                </span>
              </div>
              <button
                type="button"
                aria-label={'View ageing for ' + titles[side].toLowerCase()}
                className={styles.link}
                onClick={() => {
                  setAge(age === side ? null : side);
                }}
                aria-expanded={age === side}
              >
                <ChartNoAxesColumn size={14} aria-hidden="true" />
                {age === side ? 'Hide ageing' : 'View ageing'}
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </div>
          );
        })}
        <div
          className={styles.card}
          data-summary={matched ? 'ok' : gap !== null && review ? 'bad' : 'warn'}
        >
          <div className={styles.row}>
            <h3>
              <Scale size={16} aria-hidden="true" />
              Unexplained difference
            </h3>
            <span
              className={styles.badge}
              data-tone={matched ? 'ok' : gap !== null && review ? 'bad' : 'warn'}
            >
              {matched
                ? 'Matched'
                : accounts === null
                  ? 'Restricted'
                  : conflict
                    ? 'Unclassified'
                    : gap === null
                      ? 'Unavailable'
                      : 'Review'}
            </span>
          </div>
          <div className={styles.figure}>
            <strong>{controlAmount(gap)}</strong>
            {gap !== null && <span>Sum of absolute differences</span>}
          </div>
          {accounts !== null ? (
            <>
              <div className={styles.metrics}>
                <span>
                  Matched{' '}
                  <b>
                    {accounts.length - needsReview} of {accounts.length}
                  </b>
                </span>
                <span>
                  To review <b>{needsReview}</b>
                </span>
              </div>
              <div className={styles.progress} aria-hidden="true">
                <span style={{ flexGrow: accounts.length - needsReview }} />
                <span style={{ flexGrow: differences }} />
                <span style={{ flexGrow: unclassified }} />
              </div>
            </>
          ) : (
            <span>Ledger access required for account comparisons.</span>
          )}
        </div>
      </div>
      {age && <Ageing side={age} coverage={data.debtCoverage[age]} currency={data.currency} />}
      <div className={styles.note}>
        <Info size={15} aria-hidden="true" />
        <span>
          Ticket balances only. Opening balances and other sources still need owner verification.
          {missing.length > 0 && (
            <strong>
              {' '}
              Incomplete ticket controls for{' '}
              {missing.map((side) => titles[side].toLowerCase()).join(' and ')}.
            </strong>
          )}
        </span>
      </div>
      {accounts === null ? (
        <div className={styles.empty}>
          <LockKeyhole size={16} aria-hidden="true" />
          Ledger reconciliation is restricted.
        </div>
      ) : (
        <ControlAccounts
          accounts={accounts}
          base={base}
          dates={data}
          counts={{ all: accounts.length, differences, unclassified }}
        />
      )}
    </section>
  );
}
