'use client';

import { useId, useMemo, useState, type ReactNode } from 'react';
import { getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { Columns3 } from 'lucide-react';
import './table.css';

export interface GridColumn<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  amount?: boolean;
}

export function Grid<T>({
  rows,
  columns,
  label,
  rowId,
  emptyMessage = 'No records to display.',
}: {
  rows: readonly T[];
  columns: readonly GridColumn<T>[];
  label: string;
  rowId: (row: T) => string;
  emptyMessage?: string;
}) {
  const id = useId();
  const [hidden, setHidden] = useState<string[]>([]);
  const [choosingColumns, setChoosingColumns] = useState(false);
  const defs = useMemo<ColumnDef<T>[]>(() => columns.map((col) => ({ id: col.key })), [columns]);
  const data = useMemo(() => [...rows], [rows]);
  const table = useReactTable({
    data,
    columns: defs,
    getRowId: rowId,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    autoResetAll: false,
  });
  const visible = columns.filter((col) => !hidden.includes(col.key));
  // If the column schema changes, always retain at least one readable column.
  const cells = columns.map((col) => {
    const omitted = visible.length > 0 && hidden.includes(col.key);
    return {
      ...col,
      omitted,
      className: [col.amount && 'amount', omitted && 'grid-hidden'].filter(Boolean).join(' '),
    };
  });

  return (
    <div className="data-grid">
      {columns.length >= 4 && (
        <div className="data-grid-tools">
          <span>
            {rows.length} {rows.length === 1 ? 'row' : 'rows'} displayed
          </span>
          <details
            className="grid-columns"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
                event.currentTarget.open = false;
            }}
            onToggle={(event) => {
              setChoosingColumns(event.currentTarget.open);
            }}
          >
            <summary aria-controls={id}>
              <Columns3 size={14} aria-hidden="true" /> Columns
            </summary>
            {choosingColumns && (
              <fieldset>
                <legend>Visible columns</legend>
                {cells.map((col) => (
                  <label key={col.key}>
                    <input
                      type="checkbox"
                      aria-label={'Show ' + col.label + ' column'}
                      checked={!col.omitted}
                      disabled={!col.omitted && visible.length === 1}
                      onChange={(event) => {
                        setHidden((current) =>
                          event.target.checked
                            ? current.filter((key) => key !== col.key)
                            : [...current, col.key],
                        );
                      }}
                    />
                    {col.label}
                  </label>
                ))}
                <button
                  type="button"
                  disabled={!hidden.length}
                  onClick={() => {
                    setHidden([]);
                  }}
                >
                  Show all
                </button>
              </fieldset>
            )}
          </details>
        </div>
      )}
      <div
        className={
          'table-region grid-scroll' + (columns.some((col) => col.amount) ? ' financial-grid' : '')
        }
        role="region"
        aria-label={label}
        tabIndex={0}
      >
        <table id={id} aria-label={label}>
          <thead>
            <tr>
              {cells.map((col) => (
                <th
                  key={col.key}
                  data-print-action={col.label === 'Actions' || undefined}
                  scope="col"
                  className={col.className}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!rows.length && (
              <tr>
                <td className="grid-empty" colSpan={Math.max(1, columns.length)}>
                  {emptyMessage}
                </td>
              </tr>
            )}
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id}>
                {cells.map((col) => (
                  <td key={col.key} className={col.className} data-label={col.label}>
                    {col.render(row.original)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
