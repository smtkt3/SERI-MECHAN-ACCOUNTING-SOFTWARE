'use client';
import { allowsSection } from '@erp/contracts';

import { useEditorChanges } from '@/shared/use-editor-changes';

import { unmatchedSchemaMessage } from '@/shared/form-validation';

import { DecimalInput } from '@/shared/decimal-input';

import { useDebouncedValue } from '@/shared/use-debounced-value';
import WorkspaceLink from '@/shared/workspace-link';
import { useRef, useState, type SubmitEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { Save, Users } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  ticketPartySchema,
  type PartyProfileRecord,
  type TicketLookups,
  type TicketParty,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { visibleAmount } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, routineEntryPath, useTicketCommand } from './ticketing-data';
import { ApiError, erp } from '@/shared/api';
import { PartyProfileFields, readProfile } from './party-profile-fields';
import { AgentAdvanceDrafts } from './agent-advance-drafts';
import { PrintRegister } from '@/features/master-entry/controls';

interface PartyFields {
  kind: TicketParty['kind'];
  name: string;
  terms: string;
  credit: string;
  phone: string;
}
const empty = (): PartyFields => ({
  kind: 'agent',
  name: '',
  terms: '30',
  credit: '',
  phone: '',
});
export function TicketParties({
  base,
  agentsOnly = false,
  customersOnly = false,
  suppliersOnly = false,
}: {
  base: string;
  agentsOnly?: boolean;
  customersOnly?: boolean;
  suppliersOnly?: boolean;
}) {
  const { generation, caps, company, scope, dirty } = useCompany();
  const edits = useEditorChanges(dirty);
  const searchParams = useSearchParams();
  const [search, setSearch] = useState(() =>
    customersOnly ? (searchParams.get('search') ?? '').slice(0, 80) : '',
  );
  const [selected, setSelected] = useState<TicketParty>();
  const [advanceAgent, setAdvanceAgent] = useState<TicketParty>();
  const [form, setForm] = useState<PartyFields>(empty);
  const [open, setOpen] = useState(false);
  const [issue, setIssue] = useState('');
  const [privateProfile, setPrivateProfile] = useState<PartyProfileRecord>({
    version: 0,
    profile: {},
  });
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<unknown>();
  const openRequest = useRef<AbortController | undefined>(undefined);
  const master = agentsOnly || customersOnly;
  const directory = master || suppliersOnly;
  const kind = suppliersOnly
    ? 'supplier'
    : agentsOnly
      ? 'agent'
      : customersOnly
        ? 'direct'
        : undefined;
  const partyQuery = useDebouncedValue(search.trim());
  const list = useCompanyQuery<TicketLookups>(ticketPath + '/lookups', {
    ...(suppliersOnly && { supplierDirectory: 'true' }),
    ...(partyQuery && { search: partyQuery }),
  });
  const command = useTicketCommand(kind ? 'party-' + kind : 'party');
  const manage = caps.permissions.includes('travel.master.manage');
  const linkedSources = new Map<string, string[]>();
  for (const source of list.data?.supplierSources ?? []) {
    const names = linkedSources.get(source.supplierId) ?? [];
    names.push(
      source.name + (!source.active ? ' (inactive)' : source.approved ? '' : ' (setup needed)'),
    );
    linkedSources.set(source.supplierId, names);
  }
  const payable = list.data?.supplierAccount;
  const accountLabel = payable ? payable.code + ' · ' + payable.name : 'No active payable account';
  const page = suppliersOnly
    ? '/master-entry/supplier'
    : customersOnly
      ? '/master-entry/customer'
      : '/master-entry/agent';
  function close() {
    openRequest.current?.abort();
    setPrivateProfile({ version: 0, profile: {} });
    setOpen(false);
  }
  async function loadProfile(party: TicketParty, request: AbortController) {
    try {
      const record = await erp<PartyProfileRecord>(
        generation,
        (master ? routineEntryPath : ticketPath) + '/parties/' + party.id + '/profile',
        scope,
        {},
        { signal: request.signal },
      );
      if (!request.signal.aborted) setPrivateProfile(record);
    } catch (error) {
      if (!request.signal.aborted) {
        command.verification.promptFor(error);
        setProfileError(error);
      }
    } finally {
      if (!request.signal.aborted) setProfileLoading(false);
    }
  }
  async function edit(party?: TicketParty) {
    if (directory && open && (party?.id === selected?.id || !edits.canReplace())) return;
    if (party && master && !command.verification.authorize()) return;
    openRequest.current?.abort();
    const request = new AbortController();
    openRequest.current = request;
    setPrivateProfile({ version: 0, profile: {} });
    setProfileError(undefined);
    setSelected(party);
    setForm(
      party
        ? {
            kind: party.kind,
            name: party.name,
            terms: String(party.termsDays),
            credit: party.creditLimit ?? '',
            phone: party.phone ?? '',
          }
        : { ...empty(), kind: kind ?? 'agent', ...(suppliersOnly && { terms: '0' }) },
    );
    setIssue('');
    setOpen(true);
    setProfileLoading(Boolean(party && master));
    if (party && master) {
      await loadProfile(party, request);
    }
  }
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!command.verification.authorize(!master)) return;
    if (profileLoading || profileError) return;
    const editingRequest = openRequest.current;
    const values = new FormData(event.currentTarget);
    const profile = master ? readProfile(values, privateProfile.profile, agentsOnly) : undefined;
    const parsed = ticketPartySchema.omit({ operationId: true }).safeParse({
      kind: form.kind,
      ...(selected && { code: selected.code }),
      name: form.name,
      termsDays: /^\d+$/.test(form.terms) ? Number(form.terms) : undefined,
      creditLimit: form.kind === 'supplier' ? null : form.credit || null,
      phone: form.phone || undefined,
      ...(profile &&
        (privateProfile.version > 0 || Object.keys(profile).length > 0) && {
          profile,
          expectedProfileVersion: privateProfile.version,
        }),
    });
    if (!parsed.success) {
      setIssue(unmatchedSchemaMessage(event.currentTarget, parsed.error.issues));
      return;
    }
    const saved = await command.run(
      master ? 'routine-party' : selected ? 'party-edit' : 'party-create',
      master
        ? routineEntryPath + '/parties'
        : ticketPath + '/parties' + (selected ? '/' + selected.id : ''),
      { ...parsed.data, ...(master && selected && { id: selected.id }) },
      !master && selected ? 'PATCH' : 'POST',
    );
    if (saved && openRequest.current === editingRequest) close();
  }
  async function deactivate(party: TicketParty) {
    if (!command.verification.authorize(!master)) return;
    if (window.confirm('Deactivate ' + party.code + ' for new business?')) {
      const result = await command.run(
        'party-disable',
        ticketPath + '/parties/' + party.id + '/disable',
        {},
      );
      if (result) close();
    }
  }
  return (
    <div className={directory ? 'stack master-entry' : 'stack'}>
      <PageHeading
        icon={<Users size={21} />}
        title={
          suppliersOnly
            ? 'Supplier Info'
            : agentsOnly
              ? 'Agent Info'
              : customersOnly
                ? 'Customer Info'
                : 'Customers and suppliers'
        }
        subtitle={company.legalName}
        actions={
          <>
            {suppliersOnly && allowsSection(caps.sectionAccess, '/master-entry/source', 'view') && (
              <Button variant="outline" asChild>
                <WorkspaceLink href={base + '/master-entry/source'}>Sources Info</WorkspaceLink>
              </Button>
            )}
            {agentsOnly && (
              <Button asChild variant="outline">
                <WorkspaceLink href={base + '/ticket-parties'}>
                  Customers and suppliers
                </WorkspaceLink>
              </Button>
            )}
            {manage && allowsSection(caps.sectionAccess, page, 'create') && (
              <Button
                onClick={() => {
                  void edit();
                }}
              >
                <Users size={16} />{' '}
                {suppliersOnly
                  ? 'New supplier'
                  : agentsOnly
                    ? 'Add agent'
                    : customersOnly
                      ? 'New customer'
                      : 'New counterparty'}
              </Button>
            )}
          </>
        }
      />
      <TicketFeedback command={command} recover={close} />
      {command.error instanceof ApiError &&
        command.error.code === 'MASTER_PROFILE_UNAVAILABLE' &&
        command.error.detail && (
          <Notice title="Private profile storage is unavailable" tone="error">
            {command.error.detail}
          </Notice>
        )}
      {issue && (
        <Notice title="Check the entered details" tone="error">
          {issue}
        </Notice>
      )}
      {open && (
        <div className={directory ? 'master-entry-controls' : undefined}>
          <Panel
            title={
              selected
                ? 'Edit ' + selected.name
                : suppliersOnly
                  ? 'New supplier'
                  : agentsOnly
                    ? 'New agent'
                    : customersOnly
                      ? 'New customer'
                      : 'New counterparty'
            }
          >
            <form
              key={selected?.id ?? 'new'}
              {...(directory && edits.bind())}
              onSubmit={(event) => void save(event)}
            >
              <div className="ticket-fields">
                {!directory && (
                  <label>
                    Type
                    <select
                      disabled={Boolean(selected)}
                      value={form.kind}
                      onChange={(event) => {
                        setForm({ ...form, kind: event.target.value as PartyFields['kind'] });
                      }}
                    >
                      <option value="agent">B2B agent</option>
                      <option value="direct">Direct customer</option>
                      <option value="supplier">Supplier</option>
                    </select>
                  </label>
                )}
                <label>
                  Code
                  <input value={selected?.code ?? 'Assigned on save'} readOnly />
                </label>
                <label>
                  Name
                  <input
                    data-validation-field="name"
                    value={form.name}
                    onChange={(event) => {
                      setForm({ ...form, name: event.target.value });
                    }}
                  />
                </label>
                <label>
                  Terms in days
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={365}
                    step={1}
                    data-validation-field="termsDays"
                    value={form.terms}
                    onChange={(event) => {
                      setForm({ ...form, terms: event.target.value });
                    }}
                  />
                </label>
                {suppliersOnly && (
                  <label>
                    Payable account
                    <input readOnly value={accountLabel} />
                  </label>
                )}
                {form.kind !== 'supplier' && (
                  <label>
                    Credit limit · {company.baseCurrency}
                    <DecimalInput
                      data-validation-field="creditLimit"
                      value={form.credit}
                      onChange={(event) => {
                        setForm({ ...form, credit: event.target.value });
                      }}
                      placeholder="No configured limit"
                    />
                  </label>
                )}
                <label>
                  Contact phone
                  <input
                    type="tel"
                    maxLength={35}
                    value={form.phone}
                    onChange={(event) => {
                      setForm({ ...form, phone: event.target.value });
                    }}
                  />
                </label>
              </div>
              {profileLoading && <Notice title="Loading private profile" />}
              {Boolean(profileError) && selected && (
                <>
                  <Failure error={profileError} />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const request = openRequest.current;
                      if (!request || request.signal.aborted || !command.verification.authorize())
                        return;
                      setProfileError(undefined);
                      setProfileLoading(true);
                      void loadProfile(selected, request);
                    }}
                  >
                    Reload profile
                  </Button>
                </>
              )}
              {master && (
                <PartyProfileFields
                  key={(selected?.id ?? 'new') + ':' + String(privateProfile.version)}
                  disabled={profileLoading || Boolean(profileError)}
                  agent={agentsOnly}
                  value={privateProfile.profile}
                />
              )}
              <div className="ticket-action-row">
                <Button
                  type="submit"
                  disabled={
                    command.working ||
                    profileLoading ||
                    Boolean(profileError) ||
                    Boolean(command.pending && !command.pending.absent)
                  }
                >
                  <Save size={15} />
                  {command.verification.assured(!master) ? 'Save changes' : 'Verify to save'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    close();
                  }}
                >
                  Close
                </Button>
                {selected?.active && allowsSection(caps.sectionAccess, page, 'cancel') && (
                  <Button type="button" variant="outline" onClick={() => void deactivate(selected)}>
                    Deactivate
                  </Button>
                )}
              </div>
            </form>
          </Panel>
        </div>
      )}
      <div className={directory ? 'master-entry-controls' : undefined}>
        <Panel
          title={
            suppliersOnly
              ? 'Find suppliers'
              : agentsOnly
                ? 'Find agents'
                : customersOnly
                  ? 'Find customers'
                  : 'Find counterparties'
          }
        >
          <div className="ticket-inset">
            <label>
              Search by code or name
              <input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            </label>
          </div>
        </Panel>
      </div>
      {list.error && <Failure error={list.error} />}
      {advanceAgent && (
        <AgentAdvanceDrafts
          key={advanceAgent.id}
          party={advanceAgent}
          onClose={() => {
            setAdvanceAgent(undefined);
          }}
        />
      )}
      {list.data && (
        <Panel
          title={
            suppliersOnly
              ? 'Suppliers · ' + company.baseCurrency
              : master
                ? 'Data list'
                : 'Accounts'
          }
          aside={
            directory && allowsSection(caps.sectionAccess, page, 'print') ? (
              <PrintRegister />
            ) : undefined
          }
        >
          <div className="table-region" tabIndex={0} aria-label="Counterparty accounts">
            <table>
              <thead>
                <tr>
                  <th>{suppliersOnly ? 'Supplier' : 'Counterparty'}</th>
                  {suppliersOnly ? (
                    <>
                      <th>Linked sources</th>
                      <th>Payable account</th>
                    </>
                  ) : (
                    <th>Type</th>
                  )}
                  <th>Terms</th>
                  <th>State</th>
                  <th className="amount">{suppliersOnly ? 'Outstanding' : 'Balance'}</th>
                  <th className="amount">{suppliersOnly ? 'Overdue' : 'Credit limit'}</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {suppliersOnly && !list.data.suppliers.length && (
                  <tr>
                    <td colSpan={8}>{search ? 'No matching suppliers.' : 'No suppliers yet.'}</td>
                  </tr>
                )}
                {(suppliersOnly
                  ? list.data.suppliers
                  : kind
                    ? list.data.customers.filter((p) => p.kind === kind)
                    : [...list.data.customers, ...list.data.suppliers]
                ).map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.name}
                      <br />
                      <small>{p.code}</small>
                    </td>
                    {suppliersOnly ? (
                      <>
                        <td>{linkedSources.get(p.id)?.join(', ') ?? 'Unlinked'}</td>
                        <td>{accountLabel}</td>
                      </>
                    ) : (
                      <td>{p.kind === 'agent' ? 'B2B agent' : p.kind}</td>
                    )}
                    <td>{p.termsDays} days</td>
                    <td>{p.active ? 'Active' : 'Inactive'}</td>
                    <td className="amount">{visibleAmount(p.outstanding)}</td>
                    <td className="amount">
                      {visibleAmount(suppliersOnly ? p.overdue : p.creditLimit)}
                    </td>
                    <td>
                      <div className="actions">
                        {suppliersOnly &&
                          p.active &&
                          caps.permissions.includes('travel.ticketing.pay') &&
                          allowsSection(
                            caps.sectionAccess,
                            '/payment-vouchers/supplier',
                            'create',
                          ) && (
                            <WorkspaceLink
                              className="text-link"
                              href={
                                base +
                                '/payment-vouchers/supplier-new?supplierId=' +
                                p.id +
                                '&supplierCode=' +
                                encodeURIComponent(p.code)
                              }
                            >
                              Pay
                            </WorkspaceLink>
                          )}
                        {caps.permissions.includes('travel.reporting.read') &&
                          allowsSection(
                            caps.sectionAccess,
                            suppliersOnly ? '/source-statement' : '/ticket-dashboard',
                            'view',
                          ) && (
                            <WorkspaceLink
                              className="text-link"
                              href={
                                suppliersOnly
                                  ? base + '/source-statement?supplierId=' + p.id
                                  : base + '/ticket-dashboard/' + p.id
                              }
                            >
                              Statement
                            </WorkspaceLink>
                          )}
                        {manage && allowsSection(caps.sectionAccess, page, 'edit') && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              void edit(p);
                            }}
                          >
                            Edit
                          </Button>
                        )}
                        {p.kind === 'agent' &&
                          caps.permissions.includes('travel.ticketing.collect') && (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => {
                                setAdvanceAgent(p);
                              }}
                            >
                              Advance drafts
                            </Button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}
