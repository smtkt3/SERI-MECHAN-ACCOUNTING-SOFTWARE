'use client';
import { allowsSection } from '@erp/contracts';

import { useEditorChanges } from '@/shared/use-editor-changes';

import { showFormIssues, unmatchedSchemaMessage } from '@/shared/form-validation';
import { DecimalInput } from '@/shared/decimal-input';
import { SearchSelect } from '@/shared/search-select';
import { useDebouncedValue } from '@/shared/use-debounced-value';

import { useState, type SubmitEvent } from 'react';
import { Building2, Hotel, MapPin, Plane, Plus, Route, Save } from 'lucide-react';
import {
  masterDetailsSchema,
  ticketMasterCreateSchema,
  ticketMasterEditSchema,
  type TicketLookups,
  type MasterDetails,
  type TicketMasterEntry,
  type TicketMasterKind,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { AccountPicker, PrintRegister, RegisterTable } from '@/features/master-entry/controls';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, useTicketCommand } from './ticketing-data';

export const masterTitles: Record<TicketMasterKind, string> = {
  carrier: 'Carriers Info',
  route: 'Route Info',
  sector: 'Sectors Info',
  source: 'Sources Info',
  hotel: 'Hotel Info',
};
const masterIcons = {
  carrier: Plane,
  route: Route,
  sector: MapPin,
  source: Building2,
  hotel: Hotel,
};
const path = ticketPath + '/masters';
type MasterField = [keyof MasterDetails, string, string?];
const fields: Record<TicketMasterKind, MasterField[]> = {
  carrier: [['fullName', 'Carrier full name']],
  hotel: [
    ['phone', 'Contact number', 'tel'],
    ['email', 'Email', 'email'],
    ['fax', 'Fax', 'tel'],
    ['website', 'Website', 'url'],
    ['address', 'Contact address', 'textarea'],
  ],
  route: [
    ['costPrice', 'Cost price', 'decimal'],
    ['sellPrice', 'Sell price', 'decimal'],
    ['taxAmount', 'Reference tax amount', 'decimal'],
  ],
  sector: [['taxPercent', 'Reference tax rate (%)', 'decimal']],
  source: [],
};

export function TicketMasterCatalog({ kind }: { kind: TicketMasterKind }) {
  const MasterIcon = masterIcons[kind];
  const { caps, company, dirty } = useCompany();
  const edits = useEditorChanges(dirty);
  const [search, setSearch] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [editor, setEditor] = useState<TicketMasterEntry | 'new'>();
  const [supplierId, setSupplierId] = useState('');
  const [supplierSearch, setSupplierSearch] = useState('');
  const supplierTerm = useDebouncedValue(supplierSearch.trim());
  const directory = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { supplierDirectory: 'true' },
    kind === 'source',
  );
  const matches = useCompanyQuery<TicketLookups>(
    ticketPath + '/lookups',
    { search: supplierTerm },
    kind === 'source' && !!supplierTerm,
  );
  const choices = supplierTerm ? matches : directory;
  const linked = (id?: string) => directory.data?.supplierSources?.find((s) => s.id === id);
  const payable = directory.data?.supplierAccount;
  const [accountId, setAccountId] = useState('');
  const [sectorId, setSectorId] = useState('');
  const [sectorName, setSectorName] = useState<string>();
  const [carrierId, setCarrierId] = useState('');
  const [sectorSearch, setSectorSearch] = useState('');
  const [carrierSearch, setCarrierSearch] = useState('');
  const [issue, setIssue] = useState('');
  const [notice, setNotice] = useState('');
  const command = useTicketCommand('master-' + kind, path + '/operations/');
  const after = history.at(-1);
  const nameQuery = useDebouncedValue(search.trim());
  const sectorQuery = useDebouncedValue(sectorSearch.trim());
  const carrierQuery = useDebouncedValue(carrierSearch.trim());
  const catalog = useCompanyQuery<TicketMasterEntry[]>(path, {
    kind,
    search: nameQuery,
    includeInactive: 'true',
    ...(after && { after }),
  });
  const link = kind === 'route' && Boolean(editor);
  const sectors = useCompanyQuery<TicketMasterEntry[]>(
    path,
    { kind: 'sector', search: sectorQuery },
    link,
  );
  const carriers = useCompanyQuery<TicketMasterEntry[]>(
    path,
    { kind: 'carrier', search: carrierQuery },
    link,
  );
  const manage = caps.permissions.includes('travel.master.manage');
  const showCost = caps.permissions.includes('travel.ticketing.cost');
  const subject = kind.charAt(0).toUpperCase() + kind.slice(1);
  const current = editor === 'new' ? undefined : editor;
  const records = catalog.data?.slice(0, 50);
  const configuredFields = fields[kind].filter(([key]) => key !== 'costPrice' || showCost);
  const listFields = configuredFields.filter(([key]) => key !== 'fax' && key !== 'address');

  function edit(entry?: TicketMasterEntry) {
    if ((editor && entry?.id === current?.id) || !edits.canReplace()) return;
    setSupplierSearch('');
    setSupplierId(entry?.details?.supplierId ?? '');
    setAccountId(entry?.details?.accountId ?? '');
    setSectorId(entry?.details?.sectorId ?? '');
    setSectorName(entry?.sector ?? undefined);
    setCarrierId(entry?.details?.carrierId ?? '');
    setSectorSearch('');
    setCarrierSearch('');
    setEditor(entry ?? 'new');
    setIssue('');
    setNotice('');
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssue('');
    const data = new FormData(event.currentTarget);
    const details: Record<string, string> = {};
    for (const [key] of configuredFields) {
      const value = data.get(key);
      if (typeof value === 'string' && value.trim()) details[key] = value.trim();
    }
    let sector: string | undefined;
    if (kind === 'route') {
      if (sectorId && sectorName) {
        details.sectorId = sectorId;
        sector = sectorName;
      }
      if (carrierId) details.carrierId = carrierId;
      if (!sector || !details.carrierId) {
        const remaining = showFormIssues(event.currentTarget, [
          ...(!sector ? [{ field: 'sectorId', message: 'Select the sector.' }] : []),
          ...(!details.carrierId ? [{ field: 'carrierId', message: 'Select the carrier.' }] : []),
        ]);
        setIssue(remaining.map((issue) => issue.message).join(' '));
        return;
      }
    }
    if (kind === 'sector') {
      const flightType = data.get('flightType');
      if (typeof flightType === 'string') details.flightType = flightType;
    }
    if (kind === 'source') {
      if (accountId) details.accountId = accountId;
      if (supplierId && !linked(current?.id)?.approved) details.supplierId = supplierId;
    }
    const validated = masterDetailsSchema.safeParse(details);
    if (!validated.success) {
      setIssue(unmatchedSchemaMessage(event.currentTarget, validated.error.issues));
      return;
    }
    const schema = current ? ticketMasterEditSchema : ticketMasterCreateSchema;
    const parsed = schema.safeParse({
      operationId: crypto.randomUUID(),
      kind,
      name: data.get('name'),
      ...(current
        ? { id: current.id, expectedVersion: current.version, code: current.code }
        : kind === 'carrier'
          ? { code: data.get('code') }
          : {}),
      active: data.get('active') === 'on',
      details: validated.data,
      ...(sector && { sector }),
    });
    if (!parsed.success) {
      setIssue(unmatchedSchemaMessage(event.currentTarget, parsed.error.issues));
      return;
    }
    if (
      await command.run(
        current ? 'master-edit' : 'master-create',
        path,
        parsed.data,
        current ? 'PATCH' : 'POST',
      )
    ) {
      setEditor(undefined);
      setNotice(subject + ' saved.');
    }
  }

  return (
    <div className="stack master-entry">
      <PageHeading
        title={masterTitles[kind]}
        icon={<MasterIcon size={21} />}
        subtitle={company.legalName}
        actions={
          manage &&
          allowsSection(caps.sectionAccess, '/master-entry/' + kind, 'create') && (
            <Button
              onClick={() => {
                edit();
              }}
            >
              <Plus size={16} /> Add {kind}
            </Button>
          )
        }
      />
      <TicketFeedback
        command={command}
        recover={() => {
          setEditor(undefined);
        }}
      />
      {notice && <Notice title={notice} />}
      {issue && (
        <Notice title="Check the entered details" tone="error">
          {issue}
        </Notice>
      )}
      {editor && (
        <div className="master-entry-controls">
          <Panel title={(current ? 'Edit ' : 'New ') + kind}>
            <form
              key={current?.id ?? 'new'}
              {...edits.bind()}
              onSubmit={(event) => void save(event)}
            >
              <div className="ticket-fields">
                <label>
                  {kind === 'carrier' ? 'Airline code' : subject + ' code'}
                  {kind === 'carrier' && !current ? (
                    <input name="code" required maxLength={40} />
                  ) : (
                    <input value={current?.code ?? 'Assigned on save'} readOnly />
                  )}
                </label>
                <label>
                  {subject} name
                  <input name="name" required maxLength={80} defaultValue={current?.name} />
                </label>
                {kind === 'route' && (
                  <>
                    <SearchSelect
                      label="Sector"
                      name="sectorId"
                      required
                      placeholder="Choose sector"
                      searchHint="Sector name or code"
                      maxLength={80}
                      value={sectorId}
                      selectedLabel={sectorName}
                      options={(sectors.data ?? []).map(({ id, code, name }) => ({
                        id,
                        label: name,
                        detail: code,
                      }))}
                      pending={sectors.isFetching || sectorSearch.trim() !== sectorQuery}
                      onSearch={setSectorSearch}
                      onSelect={(id) => {
                        setSectorId(id);
                        setSectorName(sectors.data?.find((entry) => entry.id === id)?.name);
                      }}
                    />
                    {sectors.error && <Failure error={sectors.error} />}
                    <SearchSelect
                      label="Carrier"
                      name="carrierId"
                      required
                      placeholder="Choose carrier"
                      searchHint="Carrier name or code"
                      maxLength={80}
                      value={carrierId}
                      selectedLabel={carrierId ? 'Current carrier' : undefined}
                      options={(carriers.data ?? []).map(({ id, code, name, details }) => ({
                        id,
                        label: code + ' · ' + name,
                        detail: details?.fullName,
                      }))}
                      pending={carriers.isFetching || carrierSearch.trim() !== carrierQuery}
                      onSearch={setCarrierSearch}
                      onSelect={setCarrierId}
                    />
                    {carriers.error && <Failure error={carriers.error} />}
                  </>
                )}
                {configuredFields.map(([key, title, type]) => (
                  <label key={key}>
                    {title}
                    {type === 'textarea' ? (
                      <textarea name={key} maxLength={500} defaultValue={current?.details?.[key]} />
                    ) : type === 'decimal' ? (
                      <DecimalInput
                        name={key}
                        maxLength={200}
                        defaultValue={current?.details?.[key]}
                      />
                    ) : (
                      <input
                        name={key}
                        type={type}
                        maxLength={200}
                        defaultValue={current?.details?.[key]}
                      />
                    )}
                  </label>
                ))}
                {kind === 'sector' && (
                  <label>
                    Flight type
                    <select
                      name="flightType"
                      defaultValue={current?.details?.flightType ?? 'international'}
                    >
                      <option value="international">International</option>
                      <option value="domestic">Domestic</option>
                    </select>
                  </label>
                )}
                {kind === 'source' && (
                  <>
                    <SearchSelect
                      label="Supplier"
                      name="supplierId"
                      placeholder="Choose supplier"
                      searchHint="Supplier name or code"
                      value={
                        linked(current?.id)?.approved ? linked(current?.id)?.supplierId : supplierId
                      }
                      selectedLabel={linked(current?.id)?.supplierName}
                      options={(choices.data?.suppliers ?? [])
                        .filter((p) => p.active)
                        .map((p) => ({ id: p.id, label: p.name, detail: p.code }))}
                      pending={choices.isFetching || supplierSearch.trim() !== supplierTerm}
                      onSearch={setSupplierSearch}
                      onSelect={setSupplierId}
                      allowClear={!current?.details?.supplierId}
                      disabled={!directory.data || linked(current?.id)?.approved === true}
                    />
                    <label>
                      Payable account
                      <input
                        readOnly
                        value={
                          payable
                            ? payable.code + ' · ' + payable.name
                            : directory.isFetching
                              ? 'Loading…'
                              : 'No active payable account'
                        }
                      />
                    </label>
                    {((!supplierId && !linked(current?.id)?.approved) || accountId) && (
                      <AccountPicker
                        title={
                          supplierId || linked(current?.id)?.approved
                            ? 'Reference account'
                            : 'Account'
                        }
                        value={accountId}
                        onChange={setAccountId}
                      />
                    )}
                    {choices.error && <Failure error={choices.error} />}
                    {linked(current?.id)?.approved ? (
                      <p className="muted">Supplier set by the posting policy.</p>
                    ) : (
                      supplierId && (
                        <p className="muted">
                          Direct posting requires this supplier in the active sale policy.
                        </p>
                      )
                    )}
                  </>
                )}
                <label className="master-check">
                  <input name="active" type="checkbox" defaultChecked={current?.active ?? true} />{' '}
                  Active
                </label>
              </div>
              <div className="ticket-action-row">
                <Button
                  type="submit"
                  disabled={command.working || Boolean(command.pending && !command.pending.absent)}
                >
                  <Save size={16} /> {'Save ' + kind}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={command.working}
                  onClick={() => {
                    setEditor(undefined);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      <Panel title={subject + ' data list'} aside={<PrintRegister />}>
        <div className="ticket-inset master-entry-controls">
          <label>
            Search by code or name
            <input
              type="search"
              maxLength={80}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setHistory([]);
              }}
            />
          </label>
        </div>
        {catalog.error && <Failure error={catalog.error} />}
        {catalog.isPending && <Notice title="Loading master entries" />}
        {records?.length === 0 && <p className="ticket-inset muted">No matching records.</p>}
        {!!records?.length && (
          <RegisterTable
            title={subject + ' data list'}
            headings={[
              'Code',
              'Name',
              ...(kind === 'route' ? ['Sector'] : []),
              ...listFields.map(([, title]) => title),
              ...(kind === 'sector' ? ['Flight type'] : []),
              ...(kind === 'source' ? ['Supplier', 'Payable account', 'Source mapping'] : []),
              'Status',
              'Actions',
            ]}
          >
            {records.map((row) => (
              <tr key={row.id}>
                <td>{row.code}</td>
                <td>{row.name}</td>
                {kind === 'route' && <td>{row.sector}</td>}
                {listFields.map(([key]) => (
                  <td key={key}>{row.details?.[key] ?? '—'}</td>
                ))}
                {kind === 'sector' && <td>{row.details?.flightType ?? '—'}</td>}
                {kind === 'source' && (
                  <>
                    <td>{linked(row.id)?.supplierName ?? '—'}</td>
                    <td>{linked(row.id) && payable ? payable.code + ' · ' + payable.name : '—'}</td>
                    <td>
                      {directory.isPending
                        ? 'Loading…'
                        : directory.error
                          ? 'Unavailable'
                          : !linked(row.id)
                            ? 'Unlinked'
                            : !linked(row.id)?.active
                              ? 'Inactive'
                              : linked(row.id)?.approved && payable
                                ? 'Approved'
                                : 'Setup needed'}
                    </td>
                  </>
                )}
                <td>{row.active === false ? 'Inactive' : 'Active'}</td>
                <td>
                  {manage && allowsSection(caps.sectionAccess, '/master-entry/' + kind, 'edit') && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        edit(row);
                      }}
                    >
                      Edit {row.code}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </RegisterTable>
        )}
        {(history.length > 0 || (catalog.data?.length ?? 0) > 50) && (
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
              disabled={(catalog.data?.length ?? 0) <= 50}
              onClick={() => {
                const last = records?.at(-1);
                if (last) setHistory([...history, last.code]);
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
