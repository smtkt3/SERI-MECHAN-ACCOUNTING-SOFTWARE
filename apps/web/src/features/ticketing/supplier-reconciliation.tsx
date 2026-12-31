'use client';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import { Panel } from '@/shared/ui';
import { visibleAmount } from '@/shared/format';
import { compareStatement, statementRows, types, type Bill } from './supplier-model';

export function Reconciliation({
  items,
  currency,
  today,
  dispute,
}: {
  items: Bill[];
  currency: string;
  today: string;
  dispute?: ((note: string) => void) | undefined;
}) {
  const [from, start] = useState('');
  const [to, end] = useState(today);
  const [pending, loading] = useState(false);
  const [file, select] = useState<File>();
  const [error, fail] = useState('');
  const [rows, show] = useState<ReturnType<typeof compareStatement>>();
  const [all, toggle] = useState(false);
  const [page, turn] = useState(0);
  const exceptions = rows?.filter((r) => r.status !== 'Matched') ?? [];
  const filtered = all ? (rows ?? []) : exceptions;
  const limit = 40;
  async function compare() {
    if (!file || pending) return;
    loading(true);
    fail('');
    show(undefined);
    turn(0);
    try {
      const { readBspReport } = await import('../finance-review/bsp-report');
      const report = await readBspReport(file, '');
      show(compareStatement(report.rows, statementRows(items, from, to), currency));
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Check the statement format.');
    } finally {
      loading(false);
    }
  }
  return (
    <Panel title="Statement reconciliation" aside={<span>Review only · {currency}</span>}>
      <div className="agent-body">
        <form
          className="supplier-ui-form"
          onSubmit={(e) => {
            e.preventDefault();
            void compare();
          }}
        >
          <label>
            From
            <input
              type="date"
              value={from}
              disabled={pending}
              max={to || today}
              onChange={(e) => {
                start(e.target.value);
                show(undefined);
              }}
            />
          </label>
          <label>
            Through
            <input
              type="date"
              required
              value={to}
              disabled={pending}
              min={from}
              max={today}
              onChange={(e) => {
                end(e.target.value);
                show(undefined);
              }}
            />
          </label>
          <label>
            Supplier statement
            <input
              type="file"
              accept=".csv,.xlsx,.tsv"
              disabled={pending}
              onChange={(e) => {
                select(e.target.files?.[0]);
                show(undefined);
                fail('');
              }}
            />
          </label>
          <Button type="submit" disabled={!file || pending}>
            {pending ? 'Comparing…' : 'Compare statement'}
          </Button>
        </form>
        <small>
          CSV or Excel · First sheet, up to 1 MB. Use Type, Reference, Amount and optional Currency.
          Files stay in this browser.
        </small>
        <details>
          <summary>Matching rules and template</summary>
          <p>
            Use one row per reference. Types include {types.join(', ')}. Enter the current ticket or
            ancillary cost under the original receipt date. Use the ticket number, EMD, voucher or
            refund reference. Corrections use signed amounts. Multiple matches require review.
          </p>
          <a
            className="text-link"
            download="supplier-statement-template.csv"
            href={
              'data:text/csv;charset=utf-8,' +
              encodeURIComponent(
                'Type,Reference,Amount,Currency\r\nTicket,1234567890123,100.00,' +
                  currency +
                  '\r\n',
              )
            }
          >
            Download example CSV
          </a>
        </details>
        {error && <p role="alert">{error}</p>}
        {rows && (
          <>
            <div className="agent-profile">
              <strong role="status">
                {rows.length - exceptions.length} matched · {exceptions.length} to review
              </strong>
              <label>
                <input
                  type="checkbox"
                  checked={all}
                  onChange={(e) => {
                    toggle(e.target.checked);
                    turn(0);
                  }}
                />{' '}
                Include matched
              </label>
            </div>
            {filtered.length > 0 && (
              <div className="supplier-ui-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Type</th>
                      <th>Reference</th>
                      <th className="amount">Statement</th>
                      <th className="amount">Books</th>
                      <th className="amount">Difference</th>
                      <th>Result</th>
                      <th>Follow-up</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(page * limit, page * limit + limit).map((r) => (
                      <tr key={r.key}>
                        <td>{r.kind}</td>
                        <td>{r.ref}</td>
                        {[r.uploaded, r.book, r.difference].map((x, j) => (
                          <td key={j} className="amount">
                            {visibleAmount(x)}
                          </td>
                        ))}
                        <td>
                          {r.status}
                          {r.status === 'Duplicate' && (
                            <small>
                              {r.rows} statement · {r.entries} books
                            </small>
                          )}
                        </td>
                        <td>
                          {dispute && r.status !== 'Matched' ? (
                            <button
                              type="button"
                              className="text-link"
                              onClick={() => {
                                dispute(
                                  [
                                    r.status,
                                    r.kind,
                                    r.ref,
                                    currency,
                                    visibleAmount(r.difference),
                                  ].join(' · '),
                                );
                              }}
                            >
                              Raise dispute
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {filtered.length > limit && (
              <div className="actions">
                <Button
                  variant="outline"
                  disabled={!page}
                  onClick={() => {
                    turn(page - 1);
                  }}
                >
                  Previous
                </Button>
                <span>
                  {page + 1} / {Math.ceil(filtered.length / limit)}
                </span>
                <Button
                  variant="outline"
                  disabled={(page + 1) * limit >= filtered.length}
                  onClick={() => {
                    turn(page + 1);
                  }}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
