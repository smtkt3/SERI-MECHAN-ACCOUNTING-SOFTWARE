'use client';

import { RefundFollowUps } from './refund-follow-ups';
import { DateInput } from '@/shared/date-input';
import WorkspaceLink from '@/shared/workspace-link';
import { useEffect, useMemo, useRef, useState, type SubmitEvent, type ReactNode } from 'react';
import { ArrowLeftRight, Database, FileUp, Printer, RotateCcw } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  ticketCompareDatesSchema,
  type TicketCompareDatabase,
  type TicketCompareQuery,
  type TicketCompareSources,
  type TicketRefundCompareDatabase,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import {
  compareTicketCosts,
  maxPastedCharacters,
  readSourceText,
  type ComparedTicket,
  type CompareKind,
  type CompareStatus,
  type SourceTicket,
} from './ticket-compare-data';
import { sourceExtension } from './ticket-compare-file';
import { ticketPath } from './ticketing-data';

const perPage = 50;
const statuses = [
  ['matched', 'Matched'],
  ['cost-difference', 'Cost difference'],
  ['database-only', 'DB only'],
  ['source-only', 'Source only'],
  ['duplicate', 'Duplicate'],
  ['amount-review', 'Amount needs review'],
] as const;
const statusLabel = new Map<CompareStatus, string>(statuses);
type View = 'all' | CompareStatus;

type CompareDatabase = TicketCompareDatabase | TicketRefundCompareDatabase;

export function TicketCompare({
  base,
  kind = 'sale',
  onExceptions,
}: {
  base: string;
  kind?: CompareKind;
  onExceptions?: (rows: ComparedTicket[]) => void;
}) {
  const { caps, company, timezone } = useCompany();
  if (!caps.permissions.includes('travel.ticketing.cost'))
    return (
      <Notice title="Access restricted" tone="error">
        Ticket cost access is required.
      </Notice>
    );
  return (
    <ComparePage
      key={company.id + '-' + kind}
      base={base}
      kind={kind}
      currency={company.baseCurrency}
      today={localDay(timezone)}
      onExceptions={onExceptions}
    />
  );
}

function ComparePage({
  base,
  kind,
  currency,
  today,
  onExceptions,
}: {
  base: string;
  kind: CompareKind;
  currency: string;
  today: string;
  onExceptions?: (rows: ComparedTicket[]) => void;
}) {
  const refund = kind === 'refund';
  const route = ticketPath + (refund ? '/refunds/compare' : '/compare');
  const title = refund ? 'Refund Ticket Compare' : 'Ticket Compare';
  const amountHeader = refund ? 'Supplier Refund Amount' : 'Cost Price';
  const loadedTicketLabel = refund ? 'refund ticket' : 'posted ticket';
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [sourceKey, setSourceKey] = useState('');
  const [query, setQuery] = useState<TicketCompareQuery>();
  const [filterError, setFilterError] = useState('');
  const [mode, setMode] = useState<'file' | 'paste'>('file');
  const [file, setFile] = useState<File>();
  const [sheet, setSheet] = useState('');
  const [pageFrom, setPageFrom] = useState('');
  const [pageTo, setPageTo] = useState('');
  const [paste, setPaste] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [source, setSource] = useState<{ name: string; rows: SourceTicket[] }>();
  const [compared, setCompared] = useState(false);
  const [view, setView] = useState<View>('all');
  const [page, setPage] = useState(1);
  const [notes, setNotes] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const dates = ticketCompareDatesSchema.safeParse({ from, to });
  const sources = useCompanyQuery<TicketCompareSources>(
    route + '/sources',
    { from, to },
    !refund && dates.success,
  );
  const database = useCompanyQuery<CompareDatabase>(route, query ?? {}, !!query);
  const extension = sourceExtension(file);
  const current = query?.from === from && query.to === to && (query.source ?? '') === sourceKey;
  const posted = current && !database.isError ? database.data : undefined;
  const currencyMismatch =
    posted &&
    (posted.currency !== currency || posted.rows.some((row) => row.currency !== currency));
  const result = useMemo(
    () =>
      compared && posted && source && !currencyMismatch
        ? compareTicketCosts(posted.rows, source.rows)
        : undefined,
    [compared, posted, source, currencyMismatch],
  );
  const counts = useMemo(() => {
    const counts = new Map<CompareStatus, number>();
    for (const row of result ?? []) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
    return counts;
  }, [result]);
  useEffect(() => {
    onExceptions?.((result ?? []).filter((row) => row.status !== 'matched'));
  }, [onExceptions, result]);

  function refreshView() {
    setCompared(false);
    setView('all');
    setPage(1);
  }
  function clearImport() {
    setSource(undefined);
    setImportError('');
    refreshView();
  }
  function loadDatabase(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dates.success) {
      setFilterError('Choose a valid date range of up to 366 days.');
      return;
    }
    if (sourceKey && !sources.data?.some((entry) => entry.key === sourceKey)) {
      setFilterError('Select a source available for these dates.');
      return;
    }
    setFilterError('');
    refreshView();
    if (current) void database.refetch();
    else setQuery({ ...dates.data, ...(sourceKey && { source: sourceKey }) });
  }
  async function loadSource(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    clearImport();
    setImporting(true);
    try {
      if (mode === 'paste') {
        if (paste.length > maxPastedCharacters)
          throw new Error('Paste up to 500,000 characters at a time.');
        setSource({ name: 'Pasted rows', rows: await readSourceText(paste, currency, kind) });
      } else if (file) {
        const { readSourceFile } = await import('./ticket-compare-file');
        setSource({
          name: file.name,
          rows: await readSourceFile(file, currency, { from: pageFrom, to: pageTo }, sheet, kind),
        });
      }
    } catch (error) {
      setImportError(
        error instanceof Error && error.message
          ? error.message
          : 'The source could not be read. Check the file and try again.',
      );
    } finally {
      setImporting(false);
    }
  }
  function reset() {
    setFrom(today);
    setTo(today);
    setSourceKey('');
    setQuery(undefined);
    setFile(undefined);
    if (fileInput.current) fileInput.current.value = '';
    setMode('file');
    setSheet('');
    setPageFrom('');
    setPageTo('');
    setPaste('');
    setNotes('');
    setFilterError('');
    clearImport();
  }
  function show(next: View) {
    setView(next);
    setPage(1);
  }
  function compare(next: View) {
    setCompared(true);
    show(next);
  }
  const compareDisabled =
    !posted || database.isFetching || !source || importing || !!currencyMismatch;

  return (
    <div className={'stack ticket-compare' + (refund ? ' refund-compare' : '')}>
      <PageHeading
        title={title}
        subtitle={
          refund
            ? 'Compare saved refund drafts against a supplier refund export.'
            : 'Reconcile posted ticket costs against a supplier or Sabre export.'
        }
        actions={
          <>
            {refund && (
              <Button
                variant="outline"
                disabled={!posted || database.isFetching || !!currencyMismatch}
                onClick={() => {
                  window.print();
                }}
              >
                <Printer size={16} /> Print current view
              </Button>
            )}
            <Button variant="outline" disabled={importing} onClick={reset}>
              <RotateCcw size={16} /> Reset data
            </Button>
          </>
        }
      />
      {refund && <RefundFollowUps base={base} />}
      <div className="compare-inputs">
        <Panel title="Database" aside={<Database size={18} aria-hidden="true" />}>
          <form className="stack compare-form" onSubmit={loadDatabase}>
            <div className={'compare-fields' + (refund ? ' compare-dates-only' : '')}>
              <label>
                {refund ? 'Refund entry date from' : 'Accounting date from'}
                <DateInput
                  type="date"
                  required
                  value={from}
                  onChange={(event) => {
                    setFrom(event.target.value);
                    setSourceKey('');
                    setFilterError('');
                    refreshView();
                  }}
                />
              </label>
              <label>
                {refund ? 'Refund entry date to' : 'Accounting date to'}
                <DateInput
                  type="date"
                  required
                  min={from}
                  value={to}
                  onChange={(event) => {
                    setTo(event.target.value);
                    setSourceKey('');
                    setFilterError('');
                    refreshView();
                  }}
                />
              </label>
              {!refund && (
                <label>
                  Source
                  <select
                    value={sourceKey}
                    disabled={!dates.success || sources.isPending || sources.isError}
                    onChange={(event) => {
                      setSourceKey(event.target.value);
                      setFilterError('');
                      refreshView();
                    }}
                  >
                    <option value="">All sources</option>
                    {sources.data?.map((item) => (
                      <option key={item.key} value={item.key}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {sources.isError && <Failure error={sources.error} />}
            {filterError && <Notice title={filterError} tone="error" />}
            <div className="actions">
              <Button type="submit" disabled={current && database.isFetching}>
                <Database size={16} />{' '}
                {current && database.isFetching
                  ? 'Loading tickets…'
                  : refund
                    ? 'Load refund tickets'
                    : 'Load posted tickets'}
              </Button>
              {posted && (
                <span role="status">
                  {posted.rows.length} {loadedTicketLabel}
                  {posted.rows.length === 1 ? '' : 's'} loaded
                </span>
              )}
            </div>
          </form>
        </Panel>
        <Panel
          title={refund ? 'Supplier refund source' : 'Supplier or Sabre source'}
          aside={<FileUp size={18} aria-hidden="true" />}
        >
          <form className="stack compare-form" onSubmit={(event) => void loadSource(event)}>
            <fieldset disabled={importing} className="compare-form-options">
              <legend className="sr-only">Source input method</legend>
              {(
                [
                  ['file', 'Upload file'],
                  ['paste', 'Paste rows'],
                ] as const
              ).map(([value, label]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="ticket-compare-mode"
                    checked={mode === value}
                    onChange={() => {
                      setMode(value);
                      setFile(undefined);
                      clearImport();
                    }}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            {mode === 'file' ? (
              <>
                <label className="compare-field">
                  Source file
                  <input
                    ref={fileInput}
                    type="file"
                    accept=".pdf,.xlsx,.csv,.tsv,.txt"
                    disabled={importing}
                    onChange={(event) => {
                      setFile(event.currentTarget.files?.[0]);
                      setPageFrom('');
                      setPageTo('');
                      setSheet('');
                      clearImport();
                    }}
                  />
                </label>
                {extension === 'pdf' && (
                  <div className="compare-fields compare-pages">
                    <label>
                      First PDF page
                      <input
                        type="number"
                        min="1"
                        step="1"
                        placeholder="First"
                        disabled={importing}
                        value={pageFrom}
                        onChange={(event) => {
                          setPageFrom(event.target.value);
                          clearImport();
                        }}
                      />
                    </label>
                    <label>
                      Last PDF page
                      <input
                        type="number"
                        min="1"
                        step="1"
                        placeholder="Last"
                        disabled={importing}
                        value={pageTo}
                        onChange={(event) => {
                          setPageTo(event.target.value);
                          clearImport();
                        }}
                      />
                    </label>
                  </div>
                )}
                {extension === 'xlsx' && (
                  <label className="compare-field">
                    Worksheet name <span>(optional)</span>
                    <input
                      value={sheet}
                      disabled={importing}
                      placeholder="First worksheet by default"
                      maxLength={31}
                      onChange={(event) => {
                        setSheet(event.target.value);
                        clearImport();
                      }}
                    />
                  </label>
                )}
              </>
            ) : (
              <label className="compare-field">
                Ticket rows
                <textarea
                  value={paste}
                  rows={4}
                  disabled={importing}
                  placeholder={'Ticket Number,' + amountHeader + '\n2321234567890,950.00'}
                  onChange={(event) => {
                    setPaste(event.target.value);
                    clearImport();
                  }}
                />
              </label>
            )}
            <p className="compare-help">
              Use Ticket Number and {amountHeader} columns. Amounts must be in {currency}. Files
              stay in this browser.
            </p>
            {importError && (
              <Notice title="Source could not be loaded" tone="error">
                <div className="compare-import-error">{importError}</div>
              </Notice>
            )}
            <div className="actions">
              <Button
                type="submit"
                disabled={importing || (mode === 'file' ? !file : !paste.trim())}
              >
                <FileUp size={16} />{' '}
                {importing
                  ? 'Reading source…'
                  : mode === 'file'
                    ? 'Import source'
                    : 'Load pasted rows'}
              </Button>
              {source && (
                <span role="status">
                  {source.rows.length} source row{source.rows.length === 1 ? '' : 's'} loaded
                </span>
              )}
            </div>
          </form>
        </Panel>
      </div>
      {current && database.isError && <Failure error={database.error} />}
      {currencyMismatch && (
        <Notice title="Database amounts are in a different currency" tone="error">
          Reload the workspace and choose a date range with amounts in {currency}.
        </Notice>
      )}
      {refund && posted && query && (
        <p className="refund-compare-print-caption">
          Refund entry dates {accountingDay(query.from)} to {accountingDay(query.to)} · {currency}
          {' · '}
          {view === 'all' ? 'All tickets' : statusLabel.get(view)}
        </p>
      )}
      <div className={refund ? 'refund-compare-output' : undefined}>
        <Panel
          title="Comparison"
          aside={
            <Button
              disabled={compareDisabled}
              onClick={() => {
                compare('all');
              }}
            >
              <ArrowLeftRight size={16} /> Compare tickets
            </Button>
          }
        >
          {refund && (
            <div className="compare-directional actions" aria-label="Directional checks">
              <Button
                variant="outline"
                disabled={compareDisabled}
                onClick={() => {
                  compare('database-only');
                }}
              >
                DB to Source
              </Button>
              <Button
                variant="outline"
                disabled={compareDisabled}
                onClick={() => {
                  compare('source-only');
                }}
              >
                Source to DB
              </Button>
              <Button variant="ghost" disabled={!compared} onClick={refreshView}>
                Reset highlights
              </Button>
            </div>
          )}
          {result ? (
            <div className="compare-summary" role="group" aria-label="Filter comparison results">
              <CompareFilter
                selected={view === 'all'}
                onClick={() => {
                  show('all');
                }}
                count={result.length}
              >
                All tickets
              </CompareFilter>
              {statuses
                .filter(([key]) => refund || key !== 'amount-review')
                .map(([key, label]) => (
                  <CompareFilter
                    key={key}
                    selected={view === key}
                    onClick={() => {
                      show(key);
                    }}
                    count={counts.get(key) ?? 0}
                    status={key}
                  >
                    {label}
                  </CompareFilter>
                ))}
            </div>
          ) : (
            <p className="compare-help compare-guide">
              Load both lists, then compare to find differences and missing tickets in either
              direction.
            </p>
          )}
          <CompareTables
            base={base}
            refund={refund}
            currency={currency}
            result={result}
            view={view}
            posted={currencyMismatch ? undefined : posted}
            source={source}
            page={page}
            setPage={setPage}
          />
        </Panel>
        {refund && (
          <Panel title="Comparison notes">
            <div className="refund-compare-notes">
              <textarea
                aria-label="Comparison notes"
                placeholder="Record differences or follow-up"
                rows={8}
                maxLength={2000}
                value={notes}
                onChange={(event) => {
                  setNotes(event.target.value);
                }}
              />
              {notes && <p className="refund-compare-print-notes">{notes}</p>}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}

function CompareFilter({
  selected,
  onClick,
  count,
  status,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  count: number;
  status?: CompareStatus;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="compare-filter"
      aria-pressed={selected}
      onClick={onClick}
      data-status={status}
    >
      <span>{children}</span>
      <strong>{count}</strong>
    </button>
  );
}

function CompareTables({
  base,
  refund,
  currency,
  result,
  view,
  posted,
  source,
  page,
  setPage,
}: {
  base: string;
  refund: boolean;
  currency: string;
  result: ComparedTicket[] | undefined;
  view: View;
  posted: CompareDatabase | undefined;
  source: { name: string; rows: SourceTicket[] } | undefined;
  page: number;
  setPage: (page: number) => void;
}) {
  const filtered = view === 'all' ? result : result?.filter((row) => row.status === view);
  const total = filtered?.length ?? Math.max(posted?.rows.length ?? 0, source?.rows.length ?? 0);
  const pages = Math.max(1, Math.ceil(total / perPage));
  const visiblePage = Math.min(page, pages);
  const offset = (visiblePage - 1) * perPage;
  const visible = filtered?.slice(offset, offset + perPage);
  const database =
    visible ??
    (posted?.rows ?? []).slice(offset, offset + perPage).map((row) => ({
      ticketNumber: row.ticketNumber,
      database: [row],
      source: [],
      status: undefined,
    }));
  const supplied =
    visible ??
    (source?.rows ?? []).slice(offset, offset + perPage).map((row) => ({
      ticketNumber: row.ticketNumber,
      source: [row],
      database: [],
      status: undefined,
      difference: undefined,
    }));
  const empty = result ? 'No tickets in this view.' : 'No tickets loaded.';
  const databaseEmpty = !result && posted && refund ? 'No refund drafts for these dates.' : empty;
  const amount = refund ? 'Supplier refund' : 'Cost';
  return (
    <>
      <div className="compare-tables">
        <section className="compare-table-card" aria-labelledby="compare-database-title">
          <header>
            <h3 id="compare-database-title">Database tickets</h3>
            <span>{posted?.rows.length ?? 0} rows</span>
          </header>
          <div className="table-scroll">
            <table aria-label="Database tickets">
              <thead>
                <tr>
                  <th scope="col">{refund ? 'Refund / receipt' : 'Receipt no.'}</th>
                  <th scope="col">Ticket number</th>
                  <th scope="col" className="number">
                    {amount} ({currency})
                  </th>
                </tr>
              </thead>
              <tbody>
                {!database.length && (
                  <tr>
                    <td colSpan={3} className="compare-empty">
                      {databaseEmpty}
                    </td>
                  </tr>
                )}
                {database.map((item, index) => (
                  <tr
                    key={item.ticketNumber + '-' + String(index)}
                    data-status={item.status}
                    style={
                      item.status === 'duplicate'
                        ? { height: 24 + 42 * Math.max(item.database.length, item.source.length) }
                        : undefined
                    }
                  >
                    <td>
                      {item.database.length ? (
                        item.database.map((row) => (
                          <div key={'refundId' in row ? row.refundId + ':' + row.id : row.id}>
                            <WorkspaceLink
                              className="text-link"
                              href={
                                base +
                                '/ticketing/' +
                                ('refundId' in row ? 'refund-' + row.refundId : row.documentId)
                              }
                            >
                              {'refundReference' in row ? row.refundReference : row.receiptNumber}
                            </WorkspaceLink>
                            {'refundReference' in row && <small>Receipt {row.receiptNumber}</small>}
                            <small>
                              {row.issuer} · {accountingDay(row.date)} · {row.source}
                            </small>
                          </div>
                        ))
                      ) : (
                        <span className="compare-muted">Missing from DB</span>
                      )}
                    </td>
                    <td className="mono">{item.ticketNumber}</td>
                    <td className="mono number">
                      {item.database.map((row) => (
                        <div key={'refundId' in row ? row.refundId + ':' + row.id : row.id}>
                          {row.cost === null ? (
                            <span className="compare-muted">
                              {'amountIssue' in row && row.amountIssue === 'combined'
                                ? 'Shared draft total'
                                : 'Amount pending'}
                            </span>
                          ) : (
                            exact(row.cost)
                          )}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section
          className="compare-table-card compare-source-table"
          aria-labelledby="compare-source-title"
        >
          <header>
            <h3 id="compare-source-title">Source tickets</h3>
            <span title={source?.name}>{source?.name ?? 'No source loaded'}</span>
          </header>
          <div className="table-scroll">
            <table aria-label="Source tickets">
              <thead>
                <tr>
                  <th scope="col">Ticket number</th>
                  <th scope="col" className="number">
                    {amount} ({currency})
                  </th>
                  {result && <th scope="col">Result</th>}
                </tr>
              </thead>
              <tbody>
                {!supplied.length && (
                  <tr>
                    <td colSpan={result ? 3 : 2} className="compare-empty">
                      {empty}
                    </td>
                  </tr>
                )}
                {supplied.map((item, index) => (
                  <tr
                    key={item.ticketNumber + '-' + String(index)}
                    data-status={item.status}
                    style={
                      item.status === 'duplicate'
                        ? { height: 24 + 42 * Math.max(item.database.length, item.source.length) }
                        : undefined
                    }
                  >
                    <td className="mono">
                      {item.ticketNumber}
                      {item.source.map((row) => (
                        <small key={row.location}>{row.location}</small>
                      ))}
                    </td>
                    <td className="mono number">
                      {item.source.map((row) => (
                        <div key={row.location}>{exact(row.cost)}</div>
                      ))}
                    </td>
                    {item.status && (
                      <td>
                        <span className="compare-result" data-status={item.status}>
                          {statusLabel.get(item.status)}
                        </span>
                        {item.status === 'cost-difference' && item.difference && (
                          <small className="mono">{exact(item.difference)} source − DB</small>
                        )}
                        {item.status === 'duplicate' && (
                          <small>
                            {item.database.length} DB · {item.source.length} source
                          </small>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      {pages > 1 && (
        <div className="compare-pagination" aria-label="Ticket comparison pages">
          <Button
            variant="outline"
            disabled={visiblePage <= 1}
            onClick={() => {
              setPage(visiblePage - 1);
            }}
          >
            Previous
          </Button>
          <span role="status">
            Page {visiblePage} of {pages}
          </span>
          <Button
            variant="outline"
            disabled={visiblePage >= pages}
            onClick={() => {
              setPage(visiblePage + 1);
            }}
          >
            Next
          </Button>
        </div>
      )}
    </>
  );
}
