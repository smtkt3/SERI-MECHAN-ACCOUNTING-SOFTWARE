'use client';
import { RouteRates } from './route-prices';
import { ungroupDecimal } from '@/shared/format';
import { allowsSection } from '@erp/contracts';

import { useEditorChanges } from '@/shared/use-editor-changes';

import { showFormIssues, unmatchedSchemaMessage } from '@/shared/form-validation';
import { DecimalInput } from '@/shared/decimal-input';
import { SearchSelect } from '@/shared/search-select';
import { postingLabels } from './source-posting';
import { sourceBinding, type SourceSupplier } from './source-supplier';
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
import { PrintRegister, RegisterTable } from '@/features/master-entry/controls';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, useTicketCommand } from './ticketing-data';
import { controlName } from './party-account';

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
type MasterField = [
  Exclude<keyof MasterDetails, 'sourceCommissions' | 'routeFee'>,
  string,
  string?,
];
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
    ['commissionRate', 'Commission %', 'decimal'],
    ['taxAmount', 'Reference tax amount', 'decimal'],
  ],
  sector: [['taxPercent', 'Reference tax rate (%)', 'decimal']],
  source: [],
};

export function TicketMasterCatalog({
  kind,
  forSupplier,
}: {
  kind: TicketMasterKind;
  forSupplier?: SourceSupplier;
}) {
  const MasterIcon = masterIcons[kind];
  const { caps, company, dirty } = useCompany();
  const edits = useEditorChanges(dirty);
  const [search, setSearch] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [editor, setEditor] = useState<TicketMasterEntry | 'new'>();
  const [chosenSupplier, setChosenSupplier] = useState<SourceSupplier>();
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
  const supplierChoices = (choices.data?.suppliers ?? [])
    .filter((p) => p.kind === 'supplier' && p.active)
    .sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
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
  const binding = sourceBinding(current, directory.data, chosenSupplier, forSupplier);
  const records = catalog.data
    ?.slice(0, 50)
    .filter((row) => !forSupplier || sourceBinding(row, directory.data).id === forSupplier.id);
  const routeSources = useCompanyQuery<TicketMasterEntry[]>(
    path,
    { kind: 'source' },
    link && showCost,
  );
  const configuredFields = fields[kind].filter(([key]) => key !== 'commissionRate' || showCost);
  const listFields = configuredFields.filter(([key]) => key !== 'fax' && key !== 'address');

  function edit(entry?: TicketMasterEntry) {
    if ((editor && entry?.id === current?.id) || !edits.canReplace()) return;
    setSupplierSearch('');
    setChosenSupplier(undefined);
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
      if (typeof value === 'string' && value.trim())
        details[key] = kind === 'route' ? ungroupDecimal(value.trim()) : value.trim();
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
      if (binding.issue) {
        const remaining = showFormIssues(event.currentTarget, [
          { field: 'supplierId', message: binding.issue },
        ]);
        setIssue(remaining.map((item) => item.message).join(' '));
        return;
      }
      Object.assign(details, binding.details);
    }
    const sourceCommissions = { ...current?.details?.sourceCommissions };
    if (kind === 'route' && showCost)
      for (const s of routeSources.data ?? []) {
        const rate = data.get('rate-' + s.id);
        if (typeof rate !== 'string') continue;
        if (rate.trim()) sourceCommissions[s.id] = rate.trim();
        else Reflect.deleteProperty(sourceCommissions, s.id);
      }
    const validated = masterDetailsSchema.safeParse({
      // Keep historic reference prices intact on edits, without suggesting them on new receipts.
      ...(kind === 'route' &&
        current && {
          costPrice: current.details?.costPrice,
          sellPrice: current.details?.sellPrice,
          referenceFare: current.details?.referenceFare,
        }),
      ...details,
      ...(kind === 'route' &&
        showCost &&
        Object.keys(sourceCommissions).length > 0 && { sourceCommissions }),
    });
    if (!validated.success) {
      const invalidRate = validated.error.issues.find(
        (e) => e.path[0] === 'commissionRate' || e.path[0] === 'sourceCommissions',
      );
      if (invalidRate) {
        const message = 'Enter a commission from 0 to 100%, with up to four decimal places.';
        const field =
          invalidRate.path[0] === 'commissionRate'
            ? 'commissionRate'
            : 'rate-' + String(invalidRate.path[1]);
        showFormIssues(event.currentTarget, [{ field, message }]);
        setIssue(message);
        return;
      }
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
      if (kind === 'source') {
        setChosenSupplier(undefined);
        setSupplierSearch('');
        setHistory([]);
        setSearch(parsed.data.name);
      }
      setNotice(subject + ' saved.');
    }
  }

  return (
    <div className="stack master-entry">
      {forSupplier ? (
        <div className="actions">
          <strong>{forSupplier.name} · Linked sources</strong>
          {manage &&
            forSupplier.active &&
            allowsSection(caps.sectionAccess, '/master-entry/source', 'create') && (
              <Button
                onClick={() => {
                  edit();
                }}
              >
                <Plus size={16} />
                Add source
              </Button>
            )}
        </div>
      ) : (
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
      )}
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
              <div className={kind === 'route' ? 'ticket-fields route-fields' : 'ticket-fields'}>
                <label>
                  {kind === 'carrier' ? 'Airline code' : subject + ' code'}
                  {kind === 'carrier' && !current ? (
                    <input name="code" required maxLength={40} />
                  ) : (
                    <input
                      value={current?.displayCode ?? current?.code ?? 'Assigned on save'}
                      readOnly
                    />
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
                {kind === 'route' && showCost && (
                  <RouteRates details={current?.details} sources={routeSources.data ?? []} />
                )}
                {link && showCost && routeSources.error && <Failure error={routeSources.error} />}
                {configuredFields
                  .filter(() => kind !== 'route' || !showCost)
                  .map(([key, title, type]) => (
                    <label key={key}>
                      {title}
                      {type === 'textarea' ? (
                        <textarea
                          name={key}
                          maxLength={500}
                          defaultValue={current?.details?.[key]}
                        />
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
                      required={!current}
                      value={binding.id}
                      selectedLabel={binding.name}
                      options={supplierChoices.map((p) => ({
                        id: p.id,
                        label: p.name,
                        detail: p.code,
                      }))}
                      pending={choices.isFetching || supplierSearch.trim() !== supplierTerm}
                      onSearch={setSupplierSearch}
                      onSelect={(id) => {
                        setChosenSupplier(supplierChoices.find((p) => p.id === id));
                      }}
                      allowClear={false}
                      disabled={!directory.data || binding.approved || Boolean(forSupplier)}
                    />
                    {binding.id && (
                      <label>
                        Payable account
                        <input
                          readOnly
                          value={
                            binding.control
                              ? controlName(binding.control)
                              : directory.isFetching
                                ? 'Loading…'
                                : 'No active payable account'
                          }
                        />
                      </label>
                    )}
                    {supplierTerm && matches.error && <Failure error={matches.error} />}
                    {binding.id && (
                      <p className="muted">
                        {binding.issue ??
                          (binding.approved
                            ? 'Supplier set by the posting policy.'
                            : binding.assigning
                              ? directory.data?.autoLinkSources
                                ? 'The payable account follows the selected supplier.'
                                : 'Direct posting requires Finance to approve this supplier mapping.'
                              : null)}
                        {current && !binding.assigning && (
                          <>
                            {' '}
                            <SourceStatus id={current.id} directory={directory.data} />
                          </>
                        )}
                      </p>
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
                  disabled={
                    command.working ||
                    Boolean(command.pending && !command.pending.absent) ||
                    (kind === 'source' &&
                      (directory.isPending ||
                        directory.isError ||
                        Boolean(binding.id && binding.issue)))
                  }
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
        {kind === 'source' && directory.error && <Failure error={directory.error} />}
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
                <td>{row.displayCode ?? row.code}</td>
                <td>{row.name}</td>
                {kind === 'route' && <td>{row.sector}</td>}
                {listFields.map(([key]) => (
                  <td key={key}>
                    {key === 'commissionRate' && row.details?.commissionRate
                      ? row.details.commissionRate + '%'
                      : (row.details?.[key] ?? '—')}
                  </td>
                ))}
                {kind === 'sector' && <td>{row.details?.flightType ?? '—'}</td>}
                {kind === 'source' && (
                  <SourceCells row={row} directory={directory} parent={forSupplier} />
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
                      {kind === 'route' ? 'Edit' : 'Edit ' + row.code}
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
                const last = catalog.data?.[49];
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

function SourceCells({
  row,
  directory,
  parent,
}: {
  row: TicketMasterEntry;
  directory: ReturnType<typeof useCompanyQuery<TicketLookups>>;
  parent: SourceSupplier | undefined;
}) {
  const binding = sourceBinding(row, directory.data, undefined, parent);
  return (
    <>
      <td>{binding.name ?? '—'}</td>
      <td>{binding.control ? controlName(binding.control) : '—'}</td>
      <td>
        {directory.isPending ? (
          'Loading…'
        ) : directory.error ? (
          'Unavailable'
        ) : (
          <SourceStatus id={row.id} directory={directory.data} />
        )}
      </td>
    </>
  );
}

function SourceStatus({ id, directory }: { id: string; directory?: TicketLookups }) {
  const status = directory?.sourcePosting?.[id];
  if (!status) return <span className="muted">Check policy</span>;
  return (
    <span
      className={
        status === 'ready' ? 'font-semibold text-emerald-800' : 'font-semibold text-amber-800'
      }
    >
      {postingLabels[status]}
    </span>
  );
}
