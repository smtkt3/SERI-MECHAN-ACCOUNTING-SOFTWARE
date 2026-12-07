'use client';
import { DateInput } from '@/shared/date-input';

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@erp/ui/button';
import type { FinancialYearDto } from '@erp/contracts';
import { Printer, Search } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError, erp } from '@/shared/api';
import { accountingDay } from '@/shared/format';
import { Failure, Notice } from '@/shared/ui';

export interface ReportDates {
  from: string;
  to: string;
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
  const { caps } = useCompany();
  const years = useCompanyQuery<{ items: FinancialYearDto[] }>(
    'accounting/financial-years',
    {},
    fiscalYear && caps.permissions.includes('accounting.financial_year.read'),
  );
  const year = years.data?.items.find(
    ({ startDate, endDate }) => startDate <= dates.from && dates.to <= endDate,
  );
  return (
    <>
      {fiscalYear && caps.permissions.includes('accounting.financial_year.read') && (
        <label>
          Fiscal year
          <select
            aria-label="Fiscal year"
            value={year?.id ?? ''}
            onChange={(event) => {
              const next = years.data?.items.find(({ id }) => id === event.target.value);
              if (next) onChange({ from: next.startDate, to: next.endDate });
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
          value={dates.from}
          onChange={(event) => {
            onChange({ ...dates, from: event.target.value });
          }}
        />
      </label>
      <label>
        {comparison ? 'As of' : 'To'}
        <DateInput
          type="date"
          required
          value={dates.to}
          onChange={(event) => {
            onChange({ ...dates, to: event.target.value });
          }}
        />
      </label>
    </>
  );
}

export function useReportPages<T extends { nextCursor: string | null }>(
  path: string,
  filters: Record<string, string> | null,
) {
  const { generation, profile, caps, scope } = useCompany();
  const [cursors, setCursors] = useState<string[]>([]);
  const [printPages, setPrintPages] = useState<T[]>();
  const [printError, setPrintError] = useState<unknown>();
  const [printing, setPrinting] = useState(false);
  const printRequest = useRef<AbortController | null>(null);
  const selection = JSON.stringify([generation, profile.id, scope, caps, path, filters]);
  useEffect(() => {
    setPrinting(false);
    setPrintPages(undefined);
    return () => {
      printRequest.current?.abort();
      printRequest.current = null;
    };
  }, [selection]);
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
  async function print() {
    if (!filters || printRequest.current || query.isFetching || !query.data || query.error) return;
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
            ...(after && { cursor: after }),
          },
          { signal: controller.signal },
        );
        controller.signal.throwIfAborted();
        pages.push(page);
        after = page.nextCursor;
      } while (after);
      flushSync(() => {
        setPrintPages(pages);
      });
      window.print();
    } catch (err) {
      if (!controller.signal.aborted) setPrintError(err);
    } finally {
      if (printRequest.current === controller) {
        printRequest.current = null;
        setPrintPages(undefined);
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
  viewLabel = 'View',
  printLabel = 'Print',
}: {
  print: () => Promise<void>;
  canPrint: boolean;
  busy: boolean;
  viewLabel?: string;
  printLabel?: string;
}) {
  return (
    <div className="actions report-actions">
      <Button type="submit" disabled={busy}>
        <Search size={15} /> {viewLabel}
      </Button>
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
