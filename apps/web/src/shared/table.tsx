'use client';
import { useMemo } from 'react';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
export interface GridColumn<T> {
  key: string;
  label: string;
  render: (row: T) => React.ReactNode;
  amount?: boolean;
}
export function Grid<T>({
  rows,
  columns,
  label,
  rowId,
}: {
  rows: readonly T[];
  columns: readonly GridColumn<T>[];
  label: string;
  rowId: (row: T) => string;
}) {
  const defs: ColumnDef<T>[] = useMemo(
    () =>
      columns.map((col) => ({
        id: col.key,
        header: col.label,
        cell: (info) => col.render(info.row.original),
      })),
    [columns],
  );
  const data = useMemo(() => [...rows], [rows]);
  const table = useReactTable({
    data,
    columns: defs,
    getRowId: rowId,
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    autoResetAll: false,
  });
  const amount = (key: string) =>
    columns.find((col) => col.key === key)?.amount ? 'amount' : undefined;
  return (
    <div
      className={
        columns.some((column) => column.amount) ? 'table-region financial-grid' : 'table-region'
      }
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table aria-label={label}>
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => (
                <th key={header.id} scope="col" className={amount(header.column.id)}>
                  {flexRender(header.column.columnDef.header, header.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <td key={cell.id} className={amount(cell.column.id)}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
