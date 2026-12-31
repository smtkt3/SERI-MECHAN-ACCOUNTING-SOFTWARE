'use client';

import { useState, type ReactNode } from 'react';
import type { ZodType } from 'zod';
import { Button } from '@erp/ui/button';
import { Download } from 'lucide-react';
import { useCompany } from '@/entities/company-session';
import { Notice, Panel } from '@/shared/ui';
import {
  bankSignedColumns,
  bankSplitColumns,
  isBankStatement,
  downloadFile,
  exportEvidence,
  importStatement,
  type Statement,
} from './statement-files';

export function StatementInput<T extends { reference: string }>({
  title,
  schema,
  columns,
  help,
  statement,
  onChange,
  disabled,
  optional,
}: {
  title: string;
  schema: ZodType<T>;
  columns: readonly string[];
  help: ReactNode;
  statement: Statement<T> | null;
  onChange: (statement: Statement<T> | null) => void;
  disabled?: boolean;
  optional?: boolean;
}) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const bank = isBankStatement(schema);
  async function loadStatement(file: File) {
    onChange(null);
    setError('');
    setLoading(true);
    try {
      onChange(await importStatement(file, schema, columns));
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'The selected file could not be imported.',
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <Panel
      title={title}
      aside={
        bank ? (
          <div className="actions">
            {(
              [
                ['signed', 'Signed amount CSV', bankSignedColumns],
                ['split', 'Debit / credit CSV', bankSplitColumns],
              ] as const
            ).map(([name, label, keys]) => (
              <Button
                key={name}
                type="button"
                variant="outline"
                onClick={() => {
                  downloadFile(
                    'bank-statement-' + name + '-template.csv',
                    keys.join(',') + '\r\n',
                    'text/csv;charset=utf-8',
                  );
                }}
              >
                <Download size={15} />
                {label}
              </Button>
            ))}
          </div>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              downloadFile(
                title.toLowerCase().replaceAll(' ', '-') + '-template.csv',
                columns.join(',') + '\n',
                'text/csv',
              );
            }}
          >
            <Download size={15} /> CSV template
          </Button>
        )
      }
    >
      <div className="panel-body stack">
        <p className="muted">{help}</p>
        {bank && (
          <p className="muted">
            Use YYYY-MM-DD dates and a currency code such as MYR or BDT. For split columns, enter a
            deposit in Credit or a withdrawal in Debit. Leave the other blank or zero. Ledger
            references are optional.
          </p>
        )}
        <label>
          {title} CSV {optional && '(optional)'}
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={Boolean(disabled) || loading}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void loadStatement(file);
            }}
          />
        </label>
        {loading && <p role="status">Reading statement</p>}
        {error && (
          <Notice title="Import rejected" tone="error">
            {error}
          </Notice>
        )}
        {statement && (
          <div className="actions">
            <p role="status">
              {statement.name} · {statement.rows.length} rows
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                onChange(null);
              }}
            >
              Remove
            </Button>
          </div>
        )}
      </div>
    </Panel>
  );
}

export function EvidenceExport({
  name,
  label = 'Export evidence',
  period,
  payload,
}: {
  name: string;
  label?: string;
  period: { from: string; to: string };
  payload: object;
}) {
  const { company, profile } = useCompany();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function saveEvidence() {
    setPending(true);
    setError(false);
    try {
      await exportEvidence(`${name}-${period.to}`, {
        ...payload,
        type: name,
        tenantId: company.tenantId,
        companyId: company.id,
        period,
        preparedBy: profile.id,
        exportedAt: new Date().toISOString(),
      });
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        onClick={() => void saveEvidence()}
      >
        <Download size={15} /> {label}
      </Button>
      {error && (
        <p role="alert">Evidence could not be exported. Try again in the secure workspace.</p>
      )}
    </>
  );
}

export function EvidenceList<T>({
  rows,
  render,
  columns,
}: {
  rows: readonly T[];
  render: (row: T) => ReactNode;
  columns?: number;
}) {
  const [page, setPage] = useState(0);
  const size = 25;
  const current = Math.min(page, Math.max(0, Math.ceil(rows.length / size) - 1));
  const controls = rows.length > size && (
    <div className="pagination">
      <span>
        {current * size + 1}–{Math.min((current + 1) * size, rows.length)} of {rows.length}
      </span>
      <div className="actions">
        <Button
          type="button"
          variant="outline"
          disabled={current === 0}
          onClick={() => {
            setPage(current - 1);
          }}
        >
          Previous
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={(current + 1) * size >= rows.length}
          onClick={() => {
            setPage(current + 1);
          }}
        >
          Next
        </Button>
      </div>
    </div>
  );
  return (
    <>
      {rows.slice(current * size, (current + 1) * size).map(render)}
      {controls &&
        (columns ? (
          <tr>
            <td colSpan={columns}>{controls}</td>
          </tr>
        ) : (
          controls
        ))}
    </>
  );
}
