'use client';
import { DecimalInput } from '@/shared/decimal-input';
import { permissionKey } from '@/entities/company-queries';

import { useDebouncedValue } from '@/shared/use-debounced-value';

import { useState, type SubmitEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Save } from 'lucide-react';
import {
  masterDetailsSchema,
  ticketMasterCreateSchema,
  type MasterDetails,
  type TicketMasterEntry,
  type TicketMasterKind,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import {
  AccountPicker,
  label,
  PrintRegister,
  RegisterTable,
} from '@/features/master-entry/controls';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, routineEntryPath, useRoutineDirectory, useTicketCommand } from './ticketing-data';

export const masterTitles: Record<TicketMasterKind, string> = {
  carrier: 'Carriers Info',
  route: 'Route Info',
  sector: 'Sectors Info',
  source: 'Sources Info',
  hotel: 'Hotel Info',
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
  const { caps, company, generation, profile, scope } = useCompany();
  const query = useQueryClient();
  const [search, setSearch] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [editor, setEditor] = useState<TicketMasterEntry | 'new'>();
  const [accountId, setAccountId] = useState('');
  const [sectorSearch, setSectorSearch] = useState('');
  const [carrierSearch, setCarrierSearch] = useState('');
  const [issue, setIssue] = useState('');
  const [notice, setNotice] = useState('');
  const [mfa, setMfa] = useState(false);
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
  const routine = useRoutineDirectory(manage && caps.mfaLevel === 'aal1');
  const showCost = caps.permissions.includes('travel.ticketing.cost');
  const subject = kind.charAt(0).toUpperCase() + kind.slice(1);
  const current = editor === 'new' ? undefined : editor;
  const records = catalog.data?.slice(0, 50);
  const configuredFields = fields[kind].filter(([key]) => key !== 'costPrice' || showCost);
  const editFields = routine ? configuredFields.filter(([, , type]) => type !== 'decimal') : configuredFields;
  const listFields = configuredFields.filter(([key]) => key !== 'fax' && key !== 'address');

  function edit(entry?: TicketMasterEntry) {
    setAccountId(entry?.details?.accountId ?? '');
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
    for (const [key] of editFields) {
      const value = data.get(key);
      if (typeof value === 'string' && value.trim()) details[key] = value.trim();
    }
    let sector: string | undefined;
    if (kind === 'route') {
      const selected = sectors.data?.find((entry) => entry.id === data.get('sectorId'));
      if (selected?.id) {
        details.sectorId = selected.id;
        sector = selected.name;
      } else if (current?.details?.sectorId === data.get('sectorId') && current.sector) {
        details.sectorId = current.details.sectorId;
        sector = current.sector;
      }
      const carrierId = data.get('carrierId');
      if (typeof carrierId === 'string' && carrierId) details.carrierId = carrierId;
      if (!sector || !details.carrierId) {
        setIssue('Choose a sector and carrier.');
        return;
      }
    }
    if (kind === 'sector') {
      const flightType = data.get('flightType');
      if (typeof flightType === 'string') details.flightType = flightType;
    }
    if (kind === 'source' && !routine) details.accountId = accountId;
    const validated = masterDetailsSchema.safeParse(details);
    if (!validated.success) {
      const first = validated.error.issues[0];
      setIssue(
        label(String(first?.path[0] ?? 'Details')) +
          ' · ' +
          (first?.message ?? 'Check the entered fields.'),
      );
      return;
    }
    const parsed = ticketMasterCreateSchema.safeParse({
      operationId: crypto.randomUUID(),
      kind,
      name: data.get('name'),
      code: data.get('code'),
      ...(!routine && { active: data.get('active') === 'on' }),
      details: validated.data,
      ...(sector && { sector }),
    });
    if (!parsed.success) {
      setIssue(parsed.error.issues[0]?.message ?? 'Check the entered fields.');
      return;
    }
    if (!routine && caps.mfaLevel !== 'aal2') {
      setMfa(true);
      return;
    }
    if (
      await command.run(
        routine ? 'routine-master' : current ? 'master-edit' : 'master-create',
        routine ? routineEntryPath : path,
        { ...parsed.data, ...(current && { id: current.id, expectedVersion: current.version }) },
        current && !routine ? 'PATCH' : 'POST',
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
        subtitle={company.legalName}
        actions={
          manage && (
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
            <form key={current?.id ?? 'new'} onSubmit={(event) => void save(event)}>
              <div className="ticket-fields">
                <label>
                  {subject} code
                  <input
                    name="code"
                    required
                    maxLength={40}
                    defaultValue={current?.code}
                    readOnly={Boolean(current)}
                  />
                </label>
                <label>
                  {subject} name
                  <input name="name" required maxLength={80} defaultValue={current?.name} />
                </label>
                {kind === 'route' && (
                  <>
                    <label>
                      Find sector
                      <input
                        type="search"
                        maxLength={80}
                        value={sectorSearch}
                        onChange={(event) => {
                          setSectorSearch(event.target.value);
                        }}
                      />
                    </label>
                    <label>
                      Sector
                      <select
                        name="sectorId"
                        required
                        defaultValue={current?.details?.sectorId ?? ''}
                      >
                        <option value="">Choose sector</option>
                        {current?.details?.sectorId &&
                          !sectors.data?.some(
                            (entry) => entry.id === current.details?.sectorId,
                          ) && <option value={current.details.sectorId}>{current.sector}</option>}
                        {sectors.data?.map((entry) => (
                          <option value={entry.id} key={entry.id}>
                            {entry.code} · {entry.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {sectors.error && <Failure error={sectors.error} />}
                    <label>
                      Find carrier
                      <input
                        type="search"
                        maxLength={80}
                        value={carrierSearch}
                        onChange={(event) => {
                          setCarrierSearch(event.target.value);
                        }}
                      />
                    </label>
                    <label>
                      Carrier
                      <select
                        name="carrierId"
                        required
                        defaultValue={current?.details?.carrierId ?? ''}
                      >
                        <option value="">Choose carrier</option>
                        {current?.details?.carrierId &&
                          !carriers.data?.some(
                            (entry) => entry.id === current.details?.carrierId,
                          ) && <option value={current.details.carrierId}>Current carrier</option>}
                        {carriers.data?.map((entry) => (
                          <option value={entry.id} key={entry.id}>
                            {entry.code} · {entry.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {carriers.error && <Failure error={carriers.error} />}
                  </>
                )}
                {configuredFields.map(([key, title, type]) => (
                  <label key={key}>
                    {title}
                    {type === 'textarea' ? (
                      <textarea name={key} maxLength={500} defaultValue={current?.details?.[key]} />
                    ) : type === 'decimal' ? (
                      <DecimalInput disabled={routine} name={key} maxLength={200} defaultValue={current?.details?.[key]} />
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
                  <AccountPicker title="Account" value={accountId} onChange={setAccountId} disabled={routine} />
                )}
                <label className="master-check">
                  <input disabled={routine} name="active" type="checkbox" defaultChecked={current?.active ?? true} />{' '}
                  Active
                </label>
              </div>
              <div className="ticket-action-row">
                {routine && <Button type="button" variant="outline" onClick={() => setMfa(true)}>Verify for all fields</Button>}
                <Button
                  type="submit"
                  disabled={command.working || Boolean(command.pending && !command.pending.absent)}
                >
                  <Save size={16} /> {routine || caps.mfaLevel === 'aal2' ? 'Save ' + kind : 'Verify to save'}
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
                <td>{row.active === false ? 'Inactive' : 'Active'}</td>
                <td>
                  {manage && (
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
