'use client';
import { allowsSection } from '@erp/contracts';

import { useEditorChanges } from '@/shared/use-editor-changes';

import { unmatchedSchemaMessage } from '@/shared/form-validation';

import { useLayoutEffect, useState, type SubmitEvent } from 'react';
import { Boxes, FilePlus2, Printer, Save, Search } from 'lucide-react';
import {
  assetRegisterQuerySchema,
  assetRevisionSchema,
  NonNegativeMonetaryAmountStringSchema,
  type AssetEntry,
  type AssetRegister,
  type AssetRegisterQuery,
  type AssetRevision,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { TicketFeedback, useTicketCommand } from '@/features/ticketing/ticketing-data';
import { DateInput } from '@/shared/date-input';
import { DecimalInput } from '@/shared/decimal-input';
import { localDay, summaryMoney } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { AccountPicker } from './controls';
import { AssetRegisterTable, assetFilterForm, type AssetSort } from './asset-register-table';
import './asset-register.css';

const path = 'assets/register';

export function MasterAssetRegister() {
  const { company, caps, timezone, profile, dirty } = useCompany();
  const edits = useEditorChanges(dirty);
  const command = useTicketCommand('asset-register', path + '/operations/');
  const today = localDay(timezone);
  const manage = caps.permissions.includes('accounting.journal.create');
  const canCreate = manage && allowsSection(caps.sectionAccess, '/master-entry/asset', 'create');
  const canEdit = manage && allowsSection(caps.sectionAccess, '/master-entry/asset', 'edit');

  const [recordId, setRecordId] = useState('');
  const [formKey, setFormKey] = useState(0);
  const [saved, setSaved] = useState(false);
  const [filterByDate, setFilterByDate] = useState(false);
  const [filters, setFilters] = useState<AssetRegisterQuery>({});
  const [sort, setSort] = useState<AssetSort>({ field: 'id', direction: 'desc' });
  const [history, setHistory] = useState<string[]>([]);
  const [filterIssue, setFilterIssue] = useState('');
  const cursor = history.at(-1);
  const parameters = Object.fromEntries(
    Object.entries({
      ...filters,
      ...((sort.field !== 'id' || sort.direction !== 'desc') && {
        sort: sort.field,
        direction: sort.direction,
      }),
      cursor,
    }).filter(([, value]) => value !== undefined),
  ) as Record<string, string>;
  const list = useCompanyQuery<AssetRegister>(path, parameters);
  const record = useCompanyQuery<AssetRegister>(path, { assetId: recordId }, Boolean(recordId));
  const selected = record.data?.items[0];
  const waiting = command.working || Boolean(command.pending && !command.pending.absent);

  function open(id: string, justSaved = false) {
    if (!justSaved && !edits.canReplace()) return;
    setRecordId(id);
    setFormKey((current) => current + 1);
    setSaved(justSaved);
  }

  function search(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    if (!filterByDate) {
      values.delete('from');
      values.delete('to');
    }
    const raw = Object.fromEntries([...values].filter(([, value]) => value !== ''));
    const result = assetRegisterQuerySchema.safeParse(raw);
    if (!result.success) {
      setFilterIssue(
        result.error.issues.some((issue) => !issue.path.length)
          ? 'The end date must be on or after the start date.'
          : 'Check the dates and decimal values in the filters.',
      );
      return;
    }
    setFilterIssue('');
    setHistory([]);
    setFilters(result.data);
    if (!cursor && JSON.stringify(filters) === JSON.stringify(result.data)) void list.refetch();
  }

  function order(field: AssetSort['field']) {
    setSort({
      field,
      direction: sort.field === field && sort.direction === 'asc' ? 'desc' : 'asc',
    });
    setHistory([]);
  }

  return (
    <div className="stack master-entry asset-register">
      <PageHeading
        title="Asset Information"
        subtitle={company.legalName}
        icon={<Boxes size={21} />}
      />
      <TicketFeedback
        command={command}
        recover={(result) => {
          open(result.id, true);
        }}
      />
      {saved && <Notice title="Asset saved" />}
      {record.error && <Failure error={record.error} />}
      {recordId && record.isPending && <Notice title="Loading asset" />}
      {recordId && record.isSuccess && !selected && <Notice title="Asset is unavailable" />}
      {recordId && !record.isPending && !selected && manage && (
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={waiting}
            onClick={() => {
              open('');
            }}
          >
            New
          </Button>
        </div>
      )}
      {(!recordId || selected) && (
        <div className="master-entry-controls">
          <AssetForm
            edits={edits}
            key={String(formKey) + ':' + String(selected?.version ?? 'new')}
            asset={selected}
            today={today}
            currency={company.baseCurrency}
            enteredBy={profile.displayName}
            manage={selected ? canEdit : canCreate}
            waiting={waiting}
            onNew={() => {
              open('');
            }}
            save={async (values) => {
              setSaved(false);
              const result = await command.run('asset-save', path, values);
              if (result) open(result.id, true);
            }}
          />
        </div>
      )}

      <Panel title="Asset register">
        <form
          id={assetFilterForm}
          className="master-entry-controls asset-filters"
          onSubmit={search}
        >
          <div className="asset-filter-fields">
            <label className="master-check">
              <input
                type="checkbox"
                checked={filterByDate}
                onChange={(event) => {
                  setFilterByDate(event.target.checked);
                }}
              />
              Filter by purchase date
            </label>
            <label>
              From
              <DateInput
                name="from"
                defaultValue={today}
                disabled={!filterByDate}
                required={filterByDate}
              />
            </label>
            <label>
              To
              <DateInput
                name="to"
                defaultValue={today}
                disabled={!filterByDate}
                required={filterByDate}
              />
            </label>
            <label>
              Status
              <select name="status">
                <option value="">All</option>
                <option value="draft">Draft</option>
                <option value="archived">Archived</option>
              </select>
            </label>
          </div>
          <div className="asset-actions">
            <Button type="submit" variant="outline">
              <Search size={15} /> Search
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!list.data?.items.length || list.isFetching}
              onClick={() => {
                window.print();
              }}
            >
              <Printer size={15} /> Print
            </Button>
          </div>
        </form>
        {filterIssue && (
          <Notice title="Check the asset filters" tone="error">
            {filterIssue}
          </Notice>
        )}
        {list.error && <Failure error={list.error} />}
        <AssetRegisterTable
          rows={list.data?.items ?? []}
          sort={sort}
          onSort={order}
          working={list.isPending || list.isFetching}
          unavailable={Boolean(list.error)}
          onOpen={open}
          canEdit={canEdit && !waiting}
          canView={!waiting}
        />
        {(history.length > 0 || list.data?.nextCursor) && (
          <div className="asset-pagination master-entry-controls">
            <Button
              variant="outline"
              disabled={!history.length || list.isFetching}
              onClick={() => {
                setHistory(history.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <span>Page {history.length + 1}</span>
            <Button
              variant="outline"
              disabled={!list.data?.nextCursor || list.isFetching}
              onClick={() => {
                if (list.data?.nextCursor) setHistory([...history, list.data.nextCursor]);
              }}
            >
              Next
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}

function AssetForm({
  edits,
  asset,
  today,
  currency,
  enteredBy,
  manage,
  waiting,
  save,
  onNew,
}: {
  edits: ReturnType<typeof useEditorChanges>;
  asset?: AssetEntry;
  today: string;
  currency: string;
  enteredBy: string;
  manage: boolean;
  waiting: boolean;
  save: (values: AssetRevision) => Promise<void>;
  onNew: () => void;
}) {
  useLayoutEffect(edits.sync);
  const [purchaseDate, setPurchaseDate] = useState(asset?.purchaseDate ?? today);
  const [cost, setCost] = useState(asset?.cost ?? '');
  const [accounts, setAccounts] = useState({
    debit: asset?.debitAccountId ?? '',
    credit: asset?.creditAccountId ?? '',
  });
  const [issue, setIssue] = useState('');
  const hasCost =
    NonNegativeMonetaryAmountStringSchema.safeParse(cost).success && /[1-9]/.test(cost);
  const disabled = !manage || waiting;
  const currencyCode = asset?.currency ?? currency;

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const parsed = assetRevisionSchema.safeParse({
      operationId: crypto.randomUUID(),
      name: values.get('name'),
      purchaseDate,
      cost,
      depreciationPercent: values.get('depreciationPercent'),
      debitAccountId: accounts.debit,
      creditAccountId: accounts.credit,
      status: values.get('status') ?? 'draft',
      ...(asset && { id: asset.id, expectedVersion: asset.version }),
    });
    setIssue(
      parsed.success ? '' : unmatchedSchemaMessage(event.currentTarget, parsed.error.issues),
    );
    if (parsed.success) await save(parsed.data);
  }

  return (
    <Panel title="Asset details" aside={<span className="muted">{currencyCode}</span>}>
      <form {...edits.bind()} onSubmit={(event) => void submit(event)}>
        {issue && (
          <Notice title="Check the asset details" tone="error">
            {issue}
          </Notice>
        )}
        <div className="asset-form-top">
          <label>
            Asset ID
            <input readOnly value={asset?.id ?? ''} placeholder="Assigned on save" />
          </label>
          <label>
            <span>
              Purchase date{' '}
              <span className="asset-required" aria-hidden="true">
                *
              </span>
            </span>
            <DateInput
              name="purchaseDate"
              aria-label="Purchase date"
              required
              disabled={disabled}
              value={purchaseDate}
              onChange={(event) => {
                setPurchaseDate(event.target.value);
              }}
            />
          </label>
          <label>
            <span>
              Asset name{' '}
              <span className="asset-required" aria-hidden="true">
                *
              </span>
            </span>
            <input
              name="name"
              required
              disabled={disabled}
              maxLength={140}
              defaultValue={asset?.name}
            />
          </label>
          <label>
            <span>
              Purchase cost{' '}
              <span className="asset-required" aria-hidden="true">
                *
              </span>
            </span>
            <DecimalInput
              name="cost"
              required
              disabled={disabled}
              value={cost}
              onChange={(event) => {
                setCost(event.target.value);
              }}
              pattern="(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,4})?"
            />
          </label>
          <label>
            <span>
              Depreciation rate{' '}
              <span className="asset-required" aria-hidden="true">
                *
              </span>
            </span>
            <span className="asset-percent">
              <DecimalInput
                name="depreciationPercent"
                required
                disabled={disabled}
                defaultValue={asset?.depreciationPercent ?? '0'}
                pattern="(?:(?:[0-9]|[1-9][0-9])(?:\.[0-9]{1,6})?|100(?:\.0{1,6})?)"
                title="Enter a percentage from 0 to 100, with up to six decimal places."
              />
              <span aria-hidden="true">%</span>
            </span>
          </label>
        </div>
        <div className="asset-form-bottom">
          <AccountPicker
            title="Debit account"
            validationField="debitAccountId"
            classification="asset"
            value={accounts.debit}
            selectedLabel={asset?.debitAccountName}
            disabled={disabled}
            onChange={(debit) => {
              setAccounts((current) => ({ ...current, debit }));
            }}
          />
          <AccountPicker
            title="Credit account"
            validationField="creditAccountId"
            value={accounts.credit}
            selectedLabel={asset?.creditAccountName}
            disabled={disabled}
            onChange={(credit) => {
              setAccounts((current) => ({ ...current, credit }));
            }}
          />
          <label>
            Present value
            <input
              readOnly
              aria-describedby="asset-purchase-basis"
              value={hasCost ? summaryMoney(cost, currencyCode) : ''}
            />
          </label>
          <label>
            Total depreciation
            <input
              readOnly
              aria-describedby="asset-purchase-basis"
              value={hasCost ? summaryMoney('0.0000', currencyCode) : ''}
            />
          </label>
        </div>
        <div className="asset-form-footer">
          <div>
            <p>
              <strong>Entered by</strong> {asset ? (asset.enteredBy ?? 'Unavailable') : enteredBy}
            </p>
            <p id="asset-purchase-basis" className="muted">
              Values shown at purchase.
            </p>
          </div>
          {asset && (
            <label>
              Status
              <select name="status" disabled={disabled} defaultValue={asset.status}>
                <option value="draft">Draft</option>
                <option value="archived">Archived</option>
              </select>
            </label>
          )}
          {manage && (
            <div className="asset-actions">
              <Button type="button" variant="outline" disabled={waiting} onClick={onNew}>
                <FilePlus2 size={15} /> New
              </Button>
              <Button type="submit" disabled={waiting}>
                <Save size={15} /> {waiting ? 'Saving' : 'Save'}
              </Button>
            </div>
          )}
        </div>
      </form>
    </Panel>
  );
}
