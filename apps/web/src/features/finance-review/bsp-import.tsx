'use client';

import { useState } from 'react';
import { Button } from '@erp/ui/button';
import { Notice, Panel } from '@/shared/ui';
import {
  bspFields,
  mapBspReport,
  readBspReport,
  requiredBspFields,
  suggestBspColumns,
  type AirlineStatement,
  type BspField,
  type BspReport,
  type BspSelection,
} from './bsp-report';

const fields = Object.keys(bspFields) as BspField[];

export function BspImport({
  settingsHref,
  statement,
  onApply,
}: {
  settingsHref: string;
  statement: AirlineStatement | null;
  onApply: (statement: AirlineStatement | null) => void;
}) {
  const [file, setFile] = useState<File>();
  const [sheet, setSheet] = useState('');
  const [report, setReport] = useState<BspReport>();
  const [selection, setSelection] = useState<BspSelection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const headings = selection ? (report?.rows[selection.heading - 1] ?? []) : [];
  const excel = file?.name.toLowerCase().endsWith('.xlsx');

  async function inspect() {
    if (!file) return;
    setBusy(true);
    setReport(undefined);
    setSelection(undefined);
    setError('');
    try {
      const loaded = await readBspReport(file, sheet);
      const heading =
        loaded.rows.slice(0, 30).findIndex((row) => {
          const columns = suggestBspColumns(row);
          return columns.kind !== undefined && columns.document !== undefined;
        }) + 1;
      const start = heading || 1;
      const last = loaded.rows.findLastIndex((row) => row.some(Boolean)) + 1;
      setReport(loaded);
      setSelection({
        heading: start,
        last,
        columns: suggestBspColumns(loaded.rows[start - 1] ?? []),
        dateStyle: 'iso',
        ticketStyle: 'full',
      });
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'The BSPlink report could not be read.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!report || !selection) return;
    setBusy(true);
    setError('');
    try {
      onApply(await mapBspReport(report, selection));
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'The report mapping could not be applied.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Import from BSPlink"
      aside={
        <a className="text-link" href={settingsHref} target="_blank" rel="noreferrer">
          Open BSPlink settings
        </a>
      }
    >
      <div className="panel-body stack">
        <p className="muted">
          In BSPlink, open Files → Reports and download Agent Billing Details. Choose the Excel
          (.xlsx), CSV or TSV file below.
        </p>
        {statement?.bsp && (
          <div className="actions">
            <p role="status">
              {statement.name} · {statement.rows.length} mapped transactions
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                onApply(null);
              }}
            >
              Remove report
            </Button>
          </div>
        )}
        <form
          className="finance-review-filters"
          onSubmit={(event) => {
            event.preventDefault();
            void inspect();
          }}
        >
          <label>
            BSPlink report file
            <input
              type="file"
              accept=".xlsx,.csv,.tsv"
              disabled={busy}
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0]);
                setReport(undefined);
                setSelection(undefined);
                setSheet('');
                setError('');
              }}
            />
          </label>
          {excel && (
            <label>
              Excel sheet name
              <input
                placeholder="First sheet"
                maxLength={31}
                value={sheet}
                disabled={busy}
                onChange={(event) => {
                  setSheet(event.target.value);
                  setReport(undefined);
                  setSelection(undefined);
                }}
              />
            </label>
          )}
          <Button type="submit" disabled={busy || !file}>
            Read report columns
          </Button>
        </form>
        {report && selection && (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              void apply();
            }}
          >
            <fieldset className="stack" disabled={busy}>
              <legend>Report mapping</legend>
              <div className="finance-review-filters">
                <label>
                  Header row
                  <input
                    type="number"
                    min="1"
                    max={report.rows.length - 1}
                    required
                    value={selection.heading}
                    onChange={(event) => {
                      const heading = event.target.valueAsNumber;
                      setSelection({
                        ...selection,
                        heading,
                        columns: suggestBspColumns(report.rows[heading - 1] ?? []),
                      });
                    }}
                  />
                </label>
                <label>
                  Last data row
                  <input
                    type="number"
                    min={selection.heading + 1}
                    max={report.rows.length}
                    required
                    value={selection.last}
                    onChange={(event) => {
                      setSelection({ ...selection, last: event.target.valueAsNumber });
                    }}
                  />
                </label>
                <label>
                  Text date format
                  <select
                    value={selection.dateStyle}
                    onChange={(event) => {
                      setSelection({
                        ...selection,
                        dateStyle: event.target.value === 'day-first' ? 'day-first' : 'iso',
                      });
                    }}
                  >
                    <option value="iso">YYYY-MM-DD</option>
                    <option value="day-first">DD/MM/YYYY</option>
                  </select>
                </label>
                <label>
                  Ticket number format
                  <select
                    value={selection.ticketStyle}
                    onChange={(event) => {
                      const format = event.target.value;
                      setSelection({
                        ...selection,
                        ticketStyle:
                          format === 'serial' || format === 'serial-check' ? format : 'full',
                      });
                    }}
                  >
                    <option value="full">Full ticket number</option>
                    <option value="serial">10 digits plus airline code</option>
                    <option value="serial-check">
                      10 digits and check digit, plus airline code
                    </option>
                  </select>
                </label>
              </div>
              <div className="finance-review-filters">
                {fields.map((field) => (
                  <label key={field}>
                    {bspFields[field].label}
                    <select
                      value={
                        selection.columns[field] === undefined
                          ? ''
                          : String(selection.columns[field])
                      }
                      required={requiredBspFields.some((required) => required === field)}
                      onChange={(event) => {
                        const column = event.target.value;
                        const columns = {
                          ...selection.columns,
                          [field]: column ? parseInt(column, 10) : undefined,
                        };
                        setSelection({ ...selection, columns });
                      }}
                    >
                      <option value="">Choose column</option>
                      {headings.map(
                        (name, index) =>
                          name && (
                            <option key={index} value={String(index)}>
                              {String(index + 1)} · {name.slice(0, 65)}
                            </option>
                          ),
                      )}
                    </select>
                  </label>
                ))}
              </div>
              <p className="muted">
                Choose the amount column on the same basis as supplier costs in the ERP. Adjust the
                last data row to exclude footer totals.
              </p>
              {headings.length > 0 && (
                <div className="table-region finance-review-table">
                  <table aria-label="Report mapping preview">
                    <thead>
                      <tr>
                        {fields.map((field) => (
                          <th key={field} scope="col">
                            {bspFields[field].label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {report.rows
                        .slice(selection.heading, Math.min(selection.last, selection.heading + 3))
                        .map((row, index) => (
                          <tr key={index}>
                            {fields.map((field) => (
                              <td key={field}>
                                {row[selection.columns[field] ?? -1]?.slice(0, 70) ?? '—'}
                              </td>
                            ))}
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="actions">
                <Button type="submit">Use report for reconciliation</Button>
              </div>
            </fieldset>
          </form>
        )}
        {error && (
          <Notice title="BSPlink report could not be imported" tone="error">
            {error}
          </Notice>
        )}
      </div>
    </Panel>
  );
}
