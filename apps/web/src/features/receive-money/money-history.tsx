'use client';
import { useEffect, useRef, useState } from 'react';
import {
  ledgerManagementQuerySchema,
  type CashReportMovement,
  type LedgerManagementReport,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany } from '@/entities/company-session';
import { ledgerPath } from '@/entities/workspace';
import { erp } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { DateInput } from '@/shared/date-input';
import { Failure } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';

const view = 'receipts-and-payments';
export function MoneyHistory({ base }: { base: string }) {
  const { scope, generation, profile, caps } = useCompany();
  return (
    <ScopedHistory
      key={JSON.stringify([scope, generation, profile.id, caps.sectionAccess])}
      base={base}
    />
  );
}
function ScopedHistory({ base }: { base: string }) {
  const { generation, scope, timezone, company } = useCompany();
  const today = localDay(timezone);
  const [from, setFrom] = useState(today.slice(0, 7) + '-01');
  const [to, setTo] = useState(today);
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<{ rows: CashReportMovement[]; cursor: string | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const valid = ledgerManagementQuerySchema.safeParse({ view, from, to }).success;
  function reset() {
    task.current?.abort();
    setBusy(false);
    setError(undefined);
    setResult(undefined);
  }
  async function find(more: boolean) {
    if (!valid || busy) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setError(undefined);
    if (!more) setResult(undefined);
    let cursor = more && result ? result.cursor : null;
    const rows = more && result ? [...result.rows] : [];
    const keyword = search.trim().toLowerCase();
    try {
      // Use the existing scoped ledger report. Bound each request even for a sparse search.
      for (let page = 0; page < 10; page++) {
        const data: LedgerManagementReport = await erp<LedgerManagementReport>(
          generation,
          ledgerPath + '/management',
          scope,
          { view, from, to, limit: '50', ...(cursor && { cursor }) },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        for (const row of data.items) {
          if (
            'journalId' in row &&
            [
              row.number,
              row.day,
              row.description,
              row.received,
              row.paid,
              exact(row.received),
              exact(row.paid),
            ].some((value) => value.toLowerCase().includes(keyword))
          )
            rows.push(row);
        }
        cursor = data.nextCursor;
        if (!cursor || !keyword || rows.length >= (more ? (result?.rows.length ?? 0) : 0) + 50)
          break;
      }
      setResult({ rows, cursor });
    } catch (e) {
      if (!controller.signal.aborted) setError(e);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <details className="money-search panel">
      <summary>Search all posted receipts and payments</summary>
      <form
        className="report-filters"
        onSubmit={(event) => {
          event.preventDefault();
          void find(false);
        }}
      >
        <label>
          From
          <DateInput
            value={from}
            onChange={(e) => {
              reset();
              setFrom(e.target.value);
            }}
          />
        </label>
        <label>
          To
          <DateInput
            value={to}
            onChange={(e) => {
              reset();
              setTo(e.target.value);
            }}
          />
        </label>
        <label>
          Find transaction
          <input
            value={search}
            placeholder="Journal, details or amount"
            maxLength={100}
            onChange={(event) => {
              reset();
              setSearch(event.target.value);
            }}
          />
        </label>
        <Button type="submit" disabled={busy || !valid}>
          {busy ? 'Searching…' : 'Search'}
        </Button>
        <WorkspaceLink
          className="text-link"
          href={base + '/receipts-and-payments?from=' + from + '&to=' + to}
        >
          Full report
        </WorkspaceLink>
      </form>
      {!valid && <p role="alert">Choose a valid date range.</p>}
      {error !== undefined && error !== null && <Failure error={error} />}
      {result && (
        <div className="table-region">
          <table className="financial-grid">
            <thead>
              <tr>
                <th>Date</th>
                <th>Journal</th>
                <th>Details</th>
                <th className="amount">Received · {company.baseCurrency}</th>
                <th className="amount">Paid · {company.baseCurrency}</th>
                <th className="amount">Adjustment</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row) => (
                <tr key={row.key}>
                  <td>{accountingDay(row.day)}</td>
                  <td>
                    <WorkspaceLink className="text-link" href={base + '/posted/' + row.journalId}>
                      {row.number}
                    </WorkspaceLink>
                  </td>
                  <td>{row.description}</td>
                  <td className="amount">{exact(row.received)}</td>
                  <td className="amount">{exact(row.paid)}</td>
                  <td className="amount">{exact(row.adjustment)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="panel-body actions" role="status">
            {result.rows.length} found{result.cursor ? ' so far' : ''}
            {result.cursor && (
              <Button variant="outline" disabled={busy} onClick={() => void find(true)}>
                Search more
              </Button>
            )}
          </div>
        </div>
      )}
    </details>
  );
}
