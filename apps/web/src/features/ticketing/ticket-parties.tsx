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
import { CustomerDues } from './customer-dues';
import { CreditAmount, CreditNotice, useCreditIndex } from './party-credits';
import {
  PartyAccountPicker,
  SupplierPayablePicker,
  newSupplierPayable,
  controlName,
} from './party-account';
import { AgentDirectory } from './agent-directory';
import { SupplierCentre, SupplierTotals } from './supplier-centre';
import { CustomerCentre, CustomerDirectory, useCustomerAccess } from './customer-centre';
import { AgentCentre } from './agent-centre';
import { useCredits } from './party-credits';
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
  synthetic = false,
  customersOnly = false,
  suppliersOnly = false,
}: {
  base: string;
  agentsOnly?: boolean;
  synthetic?: boolean;
  customersOnly?: boolean;
  suppliersOnly?: boolean;
}) {
  const { generation, caps, company, scope, dirty } = useCompany();
  const credit = useCreditIndex(!suppliersOnly);
  const edits = useEditorChanges(dirty);
  const searchParams = useSearchParams();
  const [search, setSearch] = useState(() =>
    customersOnly ? (searchParams.get('search') ?? '').slice(0, 80) : '',
  );
  const canSeeCustomers = useCustomerAccess();
  const fullCustomers = canSeeCustomers && customersOnly;
  const customerId = fullCustomers ? searchParams.get('customer') : null;
  const supplierId = suppliersOnly ? searchParams.get('supplier') : null;
  const agentId = agentsOnly ? searchParams.get('agent') : null;
  const creditData = useCredits(agentsOnly);
  const [selected, setSelected] = useState<TicketParty>();
  const [showDues, setShowDues] = useState(false);
  const [advanceAgent, setAdvanceAgent] = useState<TicketParty>();
  const createDirect =
    customersOnly &&
    !customerId &&
    searchParams.get('new') === 'walk-in' &&
    caps.permissions.includes('travel.master.manage') &&
    allowsSection(caps.sectionAccess, '/master-entry/customer', 'create');
  const [form, setForm] = useState<PartyFields>(() =>
    createDirect ? { ...empty(), kind: 'direct' } : empty(),
  );
  const [open, setOpen] = useState(createDirect);

  const [issue, setIssue] = useState('');
  const [privateProfile, setPrivateProfile] = useState<PartyProfileRecord>({
    version: 0,
    profile: {},
  });
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<unknown>();
  const openRequest = useRef<AbortController | undefined>(
    createDirect ? new AbortController() : undefined,
  );
  const master = agentsOnly || customersOnly;
  const directory = master || suppliersOnly;
  const kind = suppliersOnly
    ? 'supplier'
    : agentsOnly
      ? 'agent'
      : customersOnly
        ? 'direct'
        : undefined;
  const creatingSupplier = open && !selected && form.kind === 'supplier';
  const partyQuery = useDebouncedValue(search.trim());
  const list = useCompanyQuery<TicketLookups>(ticketPath + '/lookups', {
    ...((directory || creatingSupplier) && { supplierDirectory: 'true' }),
    ...(customerId || agentId || supplierId
      ? { search: (searchParams.get('search') ?? '').slice(0, 80) }
      : partyQuery
        ? { search: partyQuery }
        : {}),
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
  const [control, setControl] = useState('');
  const [adding, setAdding] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const payable = creatingSupplier
    ? newSupplierPayable(
        list.data,
        control,
        manage &&
          caps.permissions.includes('accounting.control_account.manage') &&
          allowsSection(caps.sectionAccess, '/master-entry/supplier', 'create'),
        caps.permissions.includes('accounting.account.create') &&
          allowsSection(caps.sectionAccess, '/master-entry/account', 'create'),
      )
    : undefined;
  const changed =
    directory &&
    !creatingSupplier &&
    control !== (selected?.control?.dedicated ? selected.control.id : '');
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
    setConfirmation('');
    setControl(party?.control?.dedicated ? party.control.id : '');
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
    if (payable && !payable.payload) return;
    if (adding || !command.verification.authorize(!master || changed)) return;
    if (profileLoading || profileError) return;
    const editingRequest = openRequest.current;
    const values = new FormData(event.currentTarget);
    const profile = master ? readProfile(values, privateProfile.profile, agentsOnly) : undefined;
    const parsed = ticketPartySchema.omit({ operationId: true }).safeParse({
      kind: form.kind,
      ...payable?.payload,
      ...(changed && {
        control: {
          accountId: control || null,
          previous: selected?.control?.id ?? list.data?.partyControls?.shared[form.kind]?.id,
          reason: selected ? values.get('controlReason') : 'Initial dedicated account',
        },
      }),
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
    if (saved && openRequest.current === editingRequest) {
      if (payable)
        setConfirmation(
          payable.payload?.autoCreatePayable
            ? 'Supplier and dedicated payable account created.'
            : 'Supplier saved with the selected payable account.',
        );
      else if (changed)
        setConfirmation(
          saved.status === 'request'
            ? 'Transfer sent to Approvals. The current account remains active.'
            : 'Account assignment saved.',
        );
      close();
    }
  }
  const supplier = supplierId ? list.data?.suppliers.find((x) => x.id === supplierId) : undefined;
  const direct = customerId
    ? list.data?.customers.find((x) => x.id === customerId && x.kind === 'direct')
    : undefined;
  const focused = agentId
    ? list.data?.customers.find((x) => x.kind === 'agent' && x.id === agentId)
    : undefined;
  const agentEdit = manage && allowsSection(caps.sectionAccess, page, 'edit');
  const canCollect =
    caps.permissions.includes('travel.ticketing.collect') &&
    allowsSection(caps.sectionAccess, '/ticketing/new-receipt', 'create');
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
      {!customerId && !agentId && !supplierId && (
        <PageHeading
          icon={<Users size={21} />}
          title={
            suppliersOnly
              ? 'Supplier Management'
              : agentsOnly
                ? 'Agent Management'
                : customersOnly
                  ? 'Customer Management'
                  : 'Customers and suppliers'
          }
          subtitle={company.legalName}
          actions={
            <>
              {suppliersOnly &&
                allowsSection(caps.sectionAccess, '/master-entry/source', 'view') && (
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
      )}
      <TicketFeedback command={command} recover={close} />
      {confirmation && <Notice title={confirmation} />}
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
      {customersOnly &&
        !customerId &&
        caps.permissions.includes('travel.ticketing.read') &&
        allowsSection(caps.sectionAccess, '/ticketing', 'view') && (
          <>
            <div className="actions">
              <Button
                variant={showDues ? 'primary' : 'outline'}
                aria-expanded={showDues}
                onClick={() => {
                  setShowDues(!showDues);
                }}
              >
                Walk-in dues
              </Button>
            </div>
            {showDues && <CustomerDues base={base} />}
          </>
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
              {selected && selected.kind !== 'supplier' && (
                <CreditNotice base={base} partyId={selected.id} asOf="current" />
              )}
              <div className="ticket-fields">
                {!directory && (
                  <label>
                    Type
                    <select
                      disabled={Boolean(selected)}
                      value={form.kind}
                      onChange={(event) => {
                        setControl('');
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
                {payable ? (
                  <SupplierPayablePicker
                    selection={payable}
                    choose={setControl}
                    suggested={form.name}
                  />
                ) : (
                  directory && (
                    <PartyAccountPicker
                      directory={list.data}
                      party={selected}
                      kind={form.kind}
                      suggested={form.name}
                      value={control}
                      choose={setControl}
                      lock={setAdding}
                    />
                  )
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
                    adding ||
                    Boolean(payable && !payable.payload) ||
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
      {!fullCustomers && !agentId && !supplierId && (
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
      )}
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
      {suppliersOnly && !supplierId && !open && <SupplierTotals />}
      {supplierId &&
        list.isSuccess &&
        !open &&
        (supplier ? (
          <SupplierCentre
            key={supplier.id + searchParams.toString()}
            base={base}
            party={supplier}
            lookups={list.data}
            synthetic={synthetic}
            edit={
              agentEdit
                ? () => {
                    void edit(supplier);
                    window.scrollTo({ top: 0 });
                  }
                : undefined
            }
          />
        ) : (
          <Notice title="Supplier unavailable">
            <WorkspaceLink className="text-link" href={base + page}>
              Return to suppliers
            </WorkspaceLink>
          </Notice>
        ))}
      {agentsOnly &&
        list.isSuccess &&
        (agentId ? (
          focused ? (
            <AgentCentre
              key={focused.id + searchParams.toString()}
              party={focused}
              base={base}
              synthetic={synthetic}
              back={base + page}
              edit={
                agentEdit
                  ? () => {
                      void edit(focused);
                      window.scrollTo({ top: 0 });
                    }
                  : undefined
              }
              advance={() => {
                setAdvanceAgent(focused);
                window.scrollTo({ top: 0 });
              }}
            />
          ) : (
            <Notice title="Agent unavailable">
              <WorkspaceLink className="text-link" href={base + page}>
                Return to agents
              </WorkspaceLink>
            </Notice>
          )
        ) : (
          <AgentDirectory
            base={base}
            agents={list.data.customers.filter((x) => x.kind === 'agent')}
            edit={(p) => {
              void edit(p);
              window.scrollTo({ top: 0 });
            }}
            advance={setAdvanceAgent}
            available={
              creditData.isSuccess && creditData.data.canManage ? credit.parties : undefined
            }
            canEdit={agentEdit}
            canCollect={canCollect}
          />
        ))}
      {fullCustomers &&
        !open &&
        (customerId ? (
          list.isSuccess &&
          (direct ? (
            <CustomerCentre
              follow={searchParams.get('section') === 'follow'}
              key={direct.id + searchParams.toString()}
              party={direct}
              synthetic={synthetic}
              base={base}
              edit={
                agentEdit
                  ? () => {
                      void edit(direct);
                      window.scrollTo({ top: 0 });
                    }
                  : undefined
              }
            />
          ) : (
            <Notice title="Customer unavailable">
              <WorkspaceLink href={base + page} className="text-link">
                Return to customers
              </WorkspaceLink>
            </Notice>
          ))
        ) : (
          <CustomerDirectory base={base} initial={search} />
        ))}
      {!fullCustomers && !agentsOnly && !supplierId && list.data && (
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
                    <>
                      <th>Type</th>
                      <th>Receivable account</th>
                    </>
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
                      {suppliersOnly ? (
                        <WorkspaceLink
                          className="text-link"
                          href={
                            base +
                            page +
                            '?supplier=' +
                            p.id +
                            '&search=' +
                            encodeURIComponent(p.code)
                          }
                        >
                          {p.name}
                        </WorkspaceLink>
                      ) : (
                        p.name
                      )}
                      <br />
                      <small>{p.code}</small>
                    </td>
                    {suppliersOnly ? (
                      <>
                        <td>{linkedSources.get(p.id)?.join(', ') ?? 'Unlinked'}</td>
                        <td>
                          {controlName(p.control ?? list.data.supplierAccount)}
                          {p.control?.pending && <small> · Transfer pending</small>}
                        </td>
                      </>
                    ) : (
                      <>
                        <td>{p.kind === 'agent' ? 'B2B agent' : p.kind}</td>
                        <td>
                          {controlName(p.control)}
                          {p.control?.pending && <small> · Transfer pending</small>}
                        </td>
                      </>
                    )}
                    <td>{p.termsDays} days</td>
                    <td>{p.active ? 'Active' : 'Inactive'}</td>
                    <td className="amount">
                      {visibleAmount(p.outstanding)}
                      {!suppliersOnly && (
                        <CreditAmount base={base} party={p.id} amount={credit.parties.get(p.id)} />
                      )}
                    </td>
                    <td className="amount">
                      {visibleAmount(suppliersOnly ? p.overdue : p.creditLimit)}
                    </td>
                    <td>
                      <div className="actions">
                        {suppliersOnly && (
                          <WorkspaceLink
                            className="text-link"
                            aria-label={'Open ' + p.name}
                            href={
                              base +
                              page +
                              '?supplier=' +
                              p.id +
                              '&search=' +
                              encodeURIComponent(p.code)
                            }
                          >
                            Open
                          </WorkspaceLink>
                        )}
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
