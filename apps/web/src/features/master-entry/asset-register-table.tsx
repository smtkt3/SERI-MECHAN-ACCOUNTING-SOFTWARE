'use client';

import { useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3 } from 'lucide-react';
import type { AssetEntry, AssetRegisterQuery } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { DateInput } from '@/shared/date-input';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay, summaryMoney } from '@/shared/format';

export const assetFilterForm = 'asset-register-filters';

export interface AssetSort {
  field: NonNullable<AssetRegisterQuery['sort']>;
  direction: NonNullable<AssetRegisterQuery['direction']>;
}

const columns = [
  { field: 'id', name: 'Asset ID', filter: 'assetId', kind: 'text', limit: 36 },
  { field: 'purchaseDate', name: 'Purchase date', filter: 'purchaseDate', kind: 'date' },
  { field: 'name', name: 'Asset name', filter: 'name', kind: 'text', limit: 140 },
  { field: 'cost', name: 'Purchase cost', filter: 'cost', kind: 'decimal' },
  {
    field: 'depreciationPercent',
    name: 'Depreciation rate',
    filter: 'depreciationPercent',
    kind: 'decimal',
  },
  { field: 'presentValue', name: 'Present value', filter: 'presentValue', kind: 'decimal' },
  { field: 'status', name: 'Status', filter: '', kind: 'status' },
] as const;

function cell(entry: AssetEntry, field: AssetSort['field']) {
  switch (field) {
    case 'id':
      return (
        <span className="mono" title={entry.id}>
          {entry.id}
        </span>
      );
    case 'purchaseDate':
      return accountingDay(entry.purchaseDate);
    case 'name':
      return entry.name;
    case 'cost':
    case 'presentValue':
      return entry.currency + ' ' + summaryMoney(entry.cost, entry.currency);
    case 'depreciationPercent':
      return entry.depreciationPercent.replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1') + '%';
    case 'status':
      return entry.status === 'draft' ? 'Draft' : 'Archived';
  }
}

export function AssetRegisterTable({
  rows,
  sort,
  onSort,
  working,
  unavailable,
  onOpen,
  canEdit,
  canView,
}: {
  rows: AssetEntry[];
  sort: AssetSort;
  onSort: (field: AssetSort['field']) => void;
  working: boolean;
  unavailable: boolean;
  onOpen: (id: string) => void;
  canEdit: boolean;
  canView: boolean;
}) {
  const [hidden, setHidden] = useState<AssetSort['field'][]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const visible = columns.filter((column) => !hidden.includes(column.field));
  const visibleIds = rows.map((entry) => entry.id);
  const selectionCount = visibleIds.filter((id) => checked.includes(id)).length;
  const all = rows.length > 0 && selectionCount === rows.length;

  return (
    <>
      <div className="asset-table-toolbar master-entry-controls">
        <span aria-live="polite">
          {selectionCount > 0
            ? String(selectionCount) + ' selected for print'
            : String(rows.length) + ' displayed'}
        </span>
        <details className="asset-columns">
          <summary>
            <Columns3 size={15} /> Columns
          </summary>
          <div className="asset-column-options">
            {columns.map((column) => (
              <label key={column.field} className="master-check">
                <input
                  type="checkbox"
                  checked={!hidden.includes(column.field)}
                  disabled={column.field === 'name'}
                  onChange={(event) => {
                    setHidden((current) =>
                      event.target.checked
                        ? current.filter((field) => field !== column.field)
                        : [...current, column.field],
                    );
                  }}
                />
                {column.name}
              </label>
            ))}
          </div>
        </details>
      </div>
      <div
        className="table-region asset-table-region"
        tabIndex={0}
        aria-label="Asset register records"
      >
        <table className="asset-register-table">
          <thead>
            <tr>
              <th scope="col" className="asset-table-action">
                <input
                  type="checkbox"
                  aria-label="Select displayed assets for print"
                  checked={all}
                  ref={(input) => {
                    if (input) input.indeterminate = selectionCount > 0 && !all;
                  }}
                  disabled={!rows.length}
                  onChange={(event) => {
                    setChecked(event.target.checked ? visibleIds : []);
                  }}
                />
              </th>
              <th scope="col" className="asset-table-action">
                {canEdit ? 'Edit' : 'View'}
              </th>
              {visible.map((column) => {
                const ordered = sort.field === column.field;
                const Icon = ordered
                  ? sort.direction === 'asc'
                    ? ArrowUp
                    : ArrowDown
                  : ArrowUpDown;
                return (
                  <th
                    key={column.field}
                    scope="col"
                    aria-sort={
                      ordered ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                    className={column.kind === 'decimal' ? 'asset-numeric' : undefined}
                  >
                    <button
                      type="button"
                      className="asset-sort"
                      onClick={() => {
                        onSort(column.field);
                      }}
                    >
                      {column.name}
                      <Icon aria-hidden="true" size={13} />
                    </button>
                    <span className="asset-print-label">{column.name}</span>
                  </th>
                );
              })}
            </tr>
            <tr className="asset-column-filters master-entry-controls">
              <td />
              <td />
              {columns.map((column) => {
                const props = {
                  name: column.filter,
                  form: assetFilterForm,
                  'aria-label': 'Filter by ' + column.name.toLowerCase(),
                  disabled: hidden.includes(column.field),
                };
                return (
                  <td key={column.field} hidden={hidden.includes(column.field)}>
                    {column.kind === 'date' && <DateInput {...props} />}
                    {column.kind === 'decimal' && <DecimalInput {...props} />}
                    {column.kind === 'text' && (
                      <input {...props} type="search" maxLength={column.limit} />
                    )}
                  </td>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((entry) => (
              <tr key={entry.id} data-selected={checked.includes(entry.id)}>
                <td className="asset-table-action">
                  <input
                    type="checkbox"
                    aria-label={'Select ' + entry.name + ' for print'}
                    checked={checked.includes(entry.id)}
                    onChange={(event) => {
                      setChecked((current) =>
                        event.target.checked
                          ? [...current, entry.id]
                          : current.filter((id) => id !== entry.id),
                      );
                    }}
                  />
                </td>
                <td className="asset-table-action">
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={!canView}
                    aria-label={(canEdit ? 'Edit ' : 'View ') + entry.name}
                    onClick={() => {
                      onOpen(entry.id);
                    }}
                  >
                    {canEdit ? 'Edit' : 'View'}
                  </Button>
                </td>
                {visible.map((column) => (
                  <td
                    key={column.field}
                    className={column.kind === 'decimal' ? 'asset-numeric' : undefined}
                  >
                    {cell(entry, column.field)}
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={visible.length + 2} className="asset-empty">
                  {!unavailable && (working ? 'Loading assets…' : 'No matching assets.')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
