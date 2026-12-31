'use client';
import { useState, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Printer } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { controlResultSchema } from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { accountingDay } from '@/shared/format';
import { usePrintBranding } from '@/shared/print-branding';
import { LedgerPrintPaper } from '../reports/ledger-print-documents';
import { cashAmount } from './model';
import { closingSnapshot, printScope } from './cash-print-data';

type Snapshot = ReturnType<typeof closingSnapshot>;

function ClosingPaper({
  sheet,
  branch,
  day,
  synthetic,
}: {
  sheet: Snapshot;
  branch: string;
  day: string;
  synthetic: boolean;
}) {
  const { company } = useCompany();
  return (
    <LedgerPrintPaper
      legalName={company.legalName}
      currency={company.baseCurrency}
      title="Daily Cash Closing"
      source="Posted ledger and physical counts"
      synthetic={synthetic}
      landscape
      subtitle={
        <>
          <strong>{branch}</strong> · {accountingDay(day)}
          <br />
          {sheet.count} of {sheet.accounts.length} accounts counted · {sheet.approved} approved
        </>
      }
    >
      <table className="statement-table statement-cash-table">
        <caption>Posted movements</caption>
        <thead>
          <tr>
            {['Cash account', 'Opening', 'Cash in', 'Cash out', 'Corrections', 'Expected'].map(
              (h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {sheet.accounts.map((r) => (
            <tr key={r.id}>
              <th className="statement-wrap" scope="row">
                {r.name}
              </th>
              <td>{cashAmount(r.opening)}</td>
              <td>{cashAmount(r.received)}</td>
              <td>{cashAmount(r.paid)}</td>
              <td>{cashAmount(r.adjustment)}</td>
              <td>{cashAmount(r.expected)}</td>
            </tr>
          ))}
          <tr className="statement-total">
            <th scope="row">All cash accounts</th>
            <td>{sheet.opening}</td>
            <td>{sheet.received}</td>
            <td>{sheet.paid}</td>
            <td>{sheet.adjustment}</td>
            <td>{sheet.expected}</td>
          </tr>
        </tbody>
      </table>
      <table className="statement-table statement-cash-table">
        <caption>Physical counts and handover</caption>
        <thead>
          <tr>
            {[
              'Cash account',
              'Status',
              'Counted',
              'Variance',
              'Counted by',
              'Handed over to',
              'Note',
            ].map((h) => (
              <th
                key={h}
                className={h === 'Counted' || h === 'Variance' ? undefined : 'statement-text'}
                scope="col"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.accounts.map((r) => (
            <tr key={r.id}>
              <th className="statement-wrap" scope="row">
                {r.name}
              </th>
              <td className="statement-text">
                {r.state === 'Changed' ? 'Recount needed' : r.state}
              </td>
              <td>{r.current && r.counted !== null ? cashAmount(r.counted) : '—'}</td>
              <td>{r.current && r.variance !== null ? cashAmount(r.variance) : '—'}</td>
              <td className="statement-text statement-wrap">{r.countedBy}</td>
              <td className="statement-text statement-wrap">{r.handedTo}</td>
              <td className="statement-text statement-wrap">{r.note || '—'}</td>
            </tr>
          ))}
          <tr className="statement-total">
            <th colSpan={2} scope="row">
              Counted accounts only
            </th>
            <td>{sheet.counted}</td>
            <td>{sheet.variance}</td>
            <td colSpan={3} />
          </tr>
        </tbody>
      </table>
      <section className="statement-notes">
        <p>
          Expected = opening + cash in − cash out + corrections. Variance = counted − expected.
          Counts before a ledger change are excluded.
        </p>
      </section>
    </LedgerPrintPaper>
  );
}

export function useCashPrint(day: string, enabled: boolean, ready: boolean, synthetic: boolean) {
  const { caps, generation, scope } = useCompany();
  const branch = enabled ? printScope(caps) : null;
  const branding = usePrintBranding('report', null, !!branch);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState(false);
  const [sheet, setSheet] = useState<Snapshot>();
  useEffect(() => {
    setIssue(false);
    return () => request.current?.abort();
  }, [branch, day, generation, scope.companyId]);
  async function print() {
    if (!branch || !ready || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setIssue(false);
    try {
      const result = await erp<unknown>(
        generation,
        'business/controls/daily-cash',
        scope,
        { asOf: day },
        { signal: controller.signal },
      );
      controller.signal.throwIfAborted();
      const next = closingSnapshot(controlResultSchema.parse(result), day);
      flushSync(() => {
        setSheet(next);
      });
      await document.querySelector<HTMLImageElement>('[data-report-export] img')?.decode();
      controller.signal.throwIfAborted();
      window.print();
    } catch {
      if (!controller.signal.aborted) setIssue(true);
    } finally {
      request.current = null;
      setSheet(undefined);
      setBusy(false);
    }
  }
  return {
    paper:
      branch && sheet ? (
        <ClosingPaper sheet={sheet} branch={branch} day={day} synthetic={synthetic} />
      ) : null,
    issue: branch && issue,
    button: branch ? (
      <Button
        variant="outline"
        type="button"
        title="Print all cash accounts for the selected date"
        onClick={() => {
          void print();
        }}
        disabled={!ready || busy || branding.isFetching}
      >
        <Printer size={16} />
        {busy ? 'Preparing…' : 'Print / Save PDF'}
      </Button>
    ) : null,
  };
}
