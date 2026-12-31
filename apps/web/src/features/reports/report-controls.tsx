'use client';
import { DateInput } from '@/shared/date-input';

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@erp/ui/button';
import type { FinancialYearDto } from '@erp/contracts';
import { Printer, Search } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError, erp } from '@/shared/api';
import { accountingDay, localDay } from '@/shared/format';
import './report-controls.css';
import { Failure, Notice } from '@/shared/ui';

export interface ReportDates {
  from: string;
  to: string;
}

export function ReportRanges({
  dates,
  onChange,
}: {
  dates: ReportDates;
  onChange: (next: ReportDates) => void;
}) {
  const { timezone } = useCompany();
  const today = localDay(timezone);
  const monthStart = today.slice(0, 8) + '01';
  const previous = new Date(monthStart + 'T00:00:00Z');
  previous.setUTCDate(0);
  const monthEnd = previous.toISOString().slice(0, 10);
  const periods = [
    { label: 'Today', from: today, to: today },
    { label: 'Month to date', from: monthStart, to: today },
    { label: 'Last month', from: monthEnd.slice(0, 8) + '01', to: monthEnd },
    { label: 'Year to date', from: today.slice(0, 4) + '-01-01', to: today },
  ];
  return (
    <div role="group" aria-label="Quick date ranges" className="report-ranges">
      {periods.map(({ label, from, to }) => (
        <button
          key={label}
          type="button"
          aria-pressed={dates.from === from && dates.to === to}
          onClick={() => {
            onChange({ from, to });
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function DateFields({
  dates,
  onChange,
  fiscalYear = false,
  comparison = false,
}: {
  dates: ReportDates;
  onChange: (next: ReportDates) => void;
  fiscalYear?: boolean;
  comparison?: boolean;
}) {
  const { caps, timezone } = useCompany();
  const customDates = useRef<ReportDates | null>(null);
  const start = useRef<HTMLInputElement>(null);
  const [custom, setCustom] = useState(false);
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    fiscalYear && caps.permissions.includes('accounting.financial_year.read'),
  );
  const year = years.data?.items.find(
    ({ startDate, endDate }) => startDate === dates.from && dates.to === endDate,
  );
  return (
    <>
      {fiscalYear && caps.permissions.includes('accounting.financial_year.read') && (
        <label className="report-year">
          Fiscal year
          <select
            aria-label="Fiscal year"
            value={custom ? '' : (year?.id ?? '')}
            onChange={(event) => {
              const next = years.data?.items.find(({ id }) => id === event.target.value);
              setCustom(!next);
              if (next) {
                if (!year || custom) customDates.current = { from: dates.from, to: dates.to };
                onChange({ from: next.startDate, to: next.endDate });
              } else {
                if (customDates.current) onChange(customDates.current);
                start.current?.focus();
              }
            }}
          >
            <option value="">Custom dates</option>
            {years.data?.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.code} · {accountingDay(item.startDate)} – {accountingDay(item.endDate)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {comparison ? 'Compare as of' : 'From'}
        <DateInput
          type="date"
          required
          ref={start}
          timeZone={timezone}
          value={dates.from}
          onChange={(event) => {
            setCustom(false);
            onChange({ ...dates, from: event.target.value });
          }}
        />
      </label>
      <label>
        {comparison ? 'As of' : 'To'}
        <DateInput
          type="date"
          required
          timeZone={timezone}
          value={dates.to}
          onChange={(event) => {
            setCustom(false);
            onChange({ ...dates, to: event.target.value });
          }}
        />
      </label>
    </>
  );
}

interface ReportPrintOptions<T, P> {
  summaryOnly?: boolean;
  prepare: (pages: T[], signal: AbortSignal) => P | Promise<P>;
}

export function useReportPages<T extends { nextCursor: string | null }, P = never>(
  path: string,
  filters: Record<string, string> | null,
  dirty = false,
  printOptions?: ReportPrintOptions<T, P>,
) {
  const { generation, profile, caps, scope } = useCompany();
  const [cursors, setCursors] = useState<string[]>([]);
  const [printPages, setPrintPages] = useState<T[]>();
  const [printData, setPrintData] = useState<P>();
  const [printError, setPrintError] = useState<unknown>();
  const [printing, setPrinting] = useState(false);
  const printRequest = useRef<AbortController | null>(null);
  const selection = JSON.stringify([generation, profile.id, scope, caps, path, filters]);
  useEffect(() => {
    setPrinting(false);
    setPrintPages(undefined);
    setPrintData(undefined);
    return () => {
      printRequest.current?.abort();
      printRequest.current = null;
    };
  }, [selection, dirty]);
  const cursor = cursors.at(-1);
  const query = useCompanyQuery<T>(
    path,
    { ...filters, ...(cursor && { cursor }) },
    filters !== null,
  );
  function reset() {
    printRequest.current?.abort();
    setCursors([]);
    setPrintError(undefined);
  }
  const canPrint = Boolean(
    filters && !dirty && !printing && !query.isFetching && query.data && !query.error,
  );
  async function print(exportVerified?: (pages: T[]) => void) {
    if (!canPrint || !filters || printRequest.current) return;
    const controller = new AbortController();
    printRequest.current = controller;
    setPrinting(true);
    setPrintError(undefined);
    try {
      const pages: T[] = [];
      let after: string | null = null;
      do {
        if (pages.length >= 100) throw new ApiError(422, 'REPORT_PRINT_LIMIT');
        const page: T = await erp<T>(
          generation,
          path,
          scope,
          {
            ...filters,
            ...(printOptions?.summaryOnly && { limit: '1' }),
            ...(after && { cursor: after }),
          },
          { signal: controller.signal },
        );
        controller.signal.throwIfAborted();
        pages.push(page);
        after = page.nextCursor;
      } while (after && !printOptions?.summaryOnly);
      const prepared = await printOptions?.prepare(pages, controller.signal);
      controller.signal.throwIfAborted();
      if (exportVerified) {
        exportVerified(pages);
        return;
      }
      flushSync(() => {
        if (printOptions) {
          setPrintData(prepared);
        } else {
          setPrintPages(pages);
        }
      });
      if (printOptions) {
        await document
          .querySelector<HTMLImageElement>('[data-report-export] .statement-logo img')
          ?.decode();
        controller.signal.throwIfAborted();
      }
      window.print();
    } catch (err) {
      if (!controller.signal.aborted) setPrintError(err);
    } finally {
      if (printRequest.current === controller) {
        printRequest.current = null;
        setPrintPages(undefined);
        setPrintData(undefined);
        setPrinting(false);
      }
    }
  }
  return {
    query,
    reset,
    pages: printPages ?? (query.data ? [query.data] : []),
    index: cursors.length,
    printing,
    printData,
    canPrint,
    error: printError ?? query.error,
    print,
    next: () => {
      if (query.data?.nextCursor) setCursors([...cursors, query.data.nextCursor]);
    },
    previous: () => {
      setCursors(cursors.slice(0, -1));
    },
  };
}

export function ReportActions({
  print,
  canPrint,
  busy,
  dirty,
  children,
  viewLabel = 'View',
  printLabel = 'Print',
}: {
  print: () => Promise<void>;
  canPrint: boolean;
  busy: boolean;
  dirty: boolean;
  children?: React.ReactNode;
  viewLabel?: string;
  printLabel?: string;
}) {
  return (
    <>
      <div className="actions report-actions">
        <Button type="submit" disabled={busy}>
          <Search size={15} /> {viewLabel}
        </Button>
        {children}
        <Button
          type="button"
          variant="outline"
          disabled={!canPrint || busy}
          onClick={() => {
            void print();
          }}
        >
          <Printer size={15} /> {printLabel}
        </Button>
      </div>
      {dirty && (
        <p className="report-dirty" role="status">
          Filters changed. Select <strong>{viewLabel}</strong> to update the results.
        </p>
      )}
    </>
  );
}

export function ReportPagination({
  index,
  hasNext,
  next,
  previous,
  busy,
  count,
}: {
  index: number;
  hasNext: boolean;
  next: () => void;
  previous: () => void;
  busy: boolean;
  count: number;
}) {
  return (
    <div className="pagination">
      <span className="muted">
        {count} rows on page {index + 1}
      </span>
      <div className="actions">
        <Button variant="outline" disabled={index === 0 || busy} onClick={previous}>
          Previous
        </Button>
        <Button variant="outline" disabled={!hasNext || busy} onClick={next}>
          Next
        </Button>
      </div>
    </div>
  );
}

export function ReportStatus({ error, loading }: { error: unknown; loading: boolean }) {
  if (error) return <Failure error={error} />;
  if (loading) return <Notice title="Loading report" />;
  return null;
}
