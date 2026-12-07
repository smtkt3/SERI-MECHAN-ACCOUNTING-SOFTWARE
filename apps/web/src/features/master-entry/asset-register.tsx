'use client';
import { DecimalInput } from '@/shared/decimal-input';
import { accountingDay } from '@/shared/format';
import { DateInput } from '@/shared/date-input';
import { permissionKey } from '@/entities/company-queries';

import { useDebouncedValue } from '@/shared/use-debounced-value';

import { useState, type SubmitEvent } from 'react';
import { assetRevisionSchema, type AssetEntry, type AssetRegister } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { ApiError } from '@/shared/api';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { AccountPicker, PrintRegister, RegisterTable } from './controls';
import { TicketFeedback, useTicketCommand } from '@/features/ticketing/ticketing-data';
import { Authenticator } from '@/features/auth/authenticator';
import { useQueryClient } from '@tanstack/react-query';

const path = 'assets/register';

export function MasterAssetRegister() {
  const { company, caps, generation, profile, scope } = useCompany();
  const query = useQueryClient();
  const command = useTicketCommand('asset-register', path + '/operations/');
  const [mfa, setMfa] = useState(false);
  const [form, setForm] = useState<AssetEntry | 'new'>();
  const [accounts, setAccounts] = useState({ debit: '', credit: '' });
  const [filters, setFilters] = useState({ from: '', to: '', status: '', search: '' });
  const [history, setHistory] = useState<string[]>([]);
  const [issue, setIssue] = useState('');
  const validDates = !filters.from || !filters.to || filters.from <= filters.to;
  const cursor = history.at(-1);
  const nameQuery = useDebouncedValue(filters.search.trim());
  const list = useCompanyQuery<AssetRegister>(
    path,
    {
      ...Object.fromEntries(
        Object.entries({ ...filters, search: nameQuery }).filter(([, value]) => value),
      ),
      ...(cursor && { cursor }),
    },
    validDates,
  );
  const selected = form === 'new' ? undefined : form;
  const manage = caps.permissions.includes('accounting.journal.create');

  function edit(entry?: AssetEntry) {
    setAccounts({ debit: entry?.debitAccountId ?? '', credit: entry?.creditAccountId ?? '' });
    setIssue('');
    setForm(entry ?? 'new');
  }

  function filter(name: keyof typeof filters, value: string) {
    setHistory([]);
    setFilters({ ...filters, [name]: value });
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const parsed = assetRevisionSchema.safeParse({
      operationId: crypto.randomUUID(),
      name: fields.get('name'),
      purchaseDate: fields.get('purchaseDate'),
      cost: fields.get('cost'),
      depreciationPercent: fields.get('depreciationPercent'),
      debitAccountId: accounts.debit,
      creditAccountId: accounts.credit,
      status: fields.get('status') ?? 'draft',
      ...(selected && { id: selected.id, expectedVersion: selected.version }),
    });
    setIssue(parsed.success ? '' : (parsed.error.issues[0]?.message ?? 'Check the asset details.'));
    if (!parsed.success) return;
    if (caps.mfaLevel !== 'aal2') {
      setMfa(true);
      return;
    }
    if (await command.run('asset-save', path, parsed.data)) setForm(undefined);
  }

  return (
    <div className="stack master-entry">
      <PageHeading
        title="Asset Info"
        subtitle={company.legalName}
        actions={
          manage && (
            <Button
              onClick={() => {
                edit();
              }}
            >
              New asset
            </Button>
          )
        }
      />
      <TicketFeedback
        command={command}
        recover={() => {
          setForm(undefined);
        }}
      />
      {command.error instanceof ApiError && command.error.detail && (
        <p role="alert">{command.error.detail}</p>
      )}
      {issue && (
        <Notice title="Check the asset details" tone="error">
          {issue}
        </Notice>
      )}
      {form && (
        <div className="master-entry-controls">
          <Panel title={selected ? 'Edit asset draft' : 'New asset draft'}>
            <p className="ticket-inset muted">
              Save purchase details for accounting review. Depreciation and present value require
              posted asset entries.
            </p>
            <form key={selected?.id ?? 'new'} onSubmit={(event) => void save(event)}>
              <div className="ticket-fields">
                <label>
                  Asset name
                  <input name="name" required maxLength={140} defaultValue={selected?.name} />
                </label>
                <label>
                  Purchase date
                  <DateInput
                    type="date"
                    name="purchaseDate"
                    required
                    defaultValue={selected?.purchaseDate}
                  />
                </label>
                <label>
                  Purchase cost · {company.baseCurrency}
                  <DecimalInput name="cost" required defaultValue={selected?.cost} />
                </label>
                <label>
                  Depreciation rate (%)
                  <DecimalInput
                    name="depreciationPercent"
                    required
                    defaultValue={selected?.depreciationPercent}
                  />
                </label>
                <AccountPicker
                  title="Debit account"
                  classification="asset"
                  value={accounts.debit}
                  selectedLabel={selected?.debitAccountName}
                  onChange={(debit) => {
                    setAccounts({ ...accounts, debit });
                  }}
                />
                <AccountPicker
                  title="Credit account"
                  value={accounts.credit}
                  selectedLabel={selected?.creditAccountName}
                  onChange={(credit) => {
                    setAccounts({ ...accounts, credit });
                  }}
                />
                {selected && (
                  <label>
                    Status
                    <select name="status" defaultValue={selected.status}>
                      <option value="draft">Draft</option>
                      <option value="archived">Archived</option>
                    </select>
                  </label>
                )}
              </div>
              <div className="ticket-action-row">
                <Button
                  type="submit"
                  disabled={command.working || Boolean(command.pending && !command.pending.absent)}
                >
                  Save asset
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setForm(undefined);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      <Panel title="Asset data list" aside={<PrintRegister />}>
        <div className="ticket-fields master-entry-controls">
          <label>
            Search assets
            <input
              type="search"
              maxLength={100}
              value={filters.search}
              onChange={(event) => {
                filter('search', event.target.value);
              }}
            />
          </label>
          <label>
            Purchased from
            <DateInput
              type="date"
              value={filters.from}
              onChange={(event) => {
                filter('from', event.target.value);
              }}
            />
          </label>
          <label>
            Purchased to
            <DateInput
              type="date"
              value={filters.to}
              onChange={(event) => {
                filter('to', event.target.value);
              }}
            />
          </label>
          <label>
            Filter by status
            <select
              value={filters.status}
              onChange={(event) => {
                filter('status', event.target.value);
              }}
            >
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="archived">Archived</option>
            </select>
          </label>
        </div>
        {!validDates && <Notice title="End date must follow the start date" tone="error" />}
        {list.error && <Failure error={list.error} />}
        {validDates && list.isPending && <Notice title="Loading assets" />}
        {validDates && list.data?.items.length === 0 && (
          <p className="ticket-inset muted">No matching assets.</p>
        )}
        {validDates && !!list.data?.items.length && (
          <RegisterTable
            title="Asset data list"
            headings={[
              'Asset name',
              'Purchase date',
              'Purchase cost',
              'Depreciation rate',
              'Status',
              'Actions',
            ]}
          >
            {list.data.items.map((entry) => (
              <tr key={entry.id}>
                <td>{entry.name}</td>
                <td>{entry.purchaseDate ? accountingDay(entry.purchaseDate) : 'Unavailable'}</td>
                <td>
                  {entry.currency} {entry.cost}
                </td>
                <td>{entry.depreciationPercent}%</td>
                <td>{entry.status}</td>
                <td>
                  {manage && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        edit(entry);
                      }}
                    >
                      Edit
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </RegisterTable>
        )}
        {(history.length > 0 || list.data?.nextCursor) && (
          <div className="ticket-action-row master-entry-controls">
            <Button
              variant="outline"
              disabled={!history.length}
              onClick={() => {
                setHistory(history.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!list.data?.nextCursor}
              onClick={() => {
                if (list.data?.nextCursor) setHistory([...history, list.data.nextCursor]);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </Panel>
      {mfa && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setMfa(false);
          }}
          onVerified={async () => {
            await query.invalidateQueries({
              queryKey: permissionKey(generation, profile.id, scope),
            });
            setMfa(false);
          }}
        />
      )}
    </div>
  );
}
