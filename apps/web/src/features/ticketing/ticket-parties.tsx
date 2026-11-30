'use client';
import { useState, type SubmitEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Save, Users } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { ticketPartySchema, type TicketLookups, type TicketParty } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { exact } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, useTicketCommand } from './ticketing-data';

interface PartyFields {
  kind: TicketParty['kind'];
  code: string;
  name: string;
  terms: string;
  credit: string;
  phone: string;
}
const empty = (): PartyFields => ({
  kind: 'agent',
  code: '',
  name: '',
  terms: '30',
  credit: '',
  phone: '',
});
export function TicketParties({
  base,
  agentsOnly = false,
}: {
  base: string;
  agentsOnly?: boolean;
}) {
  const { generation, caps, company } = useCompany();
  const query = useQueryClient();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<TicketParty>();
  const [form, setForm] = useState<PartyFields>(empty);
  const [open, setOpen] = useState(false);
  const [mfa, setMfa] = useState(false);
  const [issue, setIssue] = useState('');
  const list = useCompanyQuery<TicketLookups>(ticketPath + '/lookups', search ? { search } : {});
  const command = useTicketCommand('party');
  const manage = caps.permissions.includes('travel.master.manage');
  function edit(party?: TicketParty) {
    setSelected(party);
    setForm(
      party
        ? {
            kind: party.kind,
            code: party.code,
            name: party.name,
            terms: String(party.termsDays),
            credit: party.creditLimit ?? '',
            phone: party.phone ?? '',
          }
        : empty(),
    );
    setIssue('');
    setOpen(true);
  }
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (caps.mfaLevel !== 'aal2') {
      setMfa(true);
      return;
    }
    const parsed = ticketPartySchema.omit({ operationId: true }).safeParse({
      kind: form.kind,
      code: form.code,
      name: form.name,
      termsDays: /^\d+$/.test(form.terms) ? Number(form.terms) : undefined,
      creditLimit: form.kind === 'supplier' ? null : form.credit || null,
      phone: form.phone || undefined,
    });
    if (!parsed.success) {
      setIssue(
        parsed.error.issues.map((item) => item.path.join(' ') + ' ' + item.message).join(' · '),
      );
      return;
    }
    const saved = await command.run(
      selected ? 'party-edit' : 'party-create',
      ticketPath + '/parties' + (selected ? '/' + selected.id : ''),
      parsed.data,
      selected ? 'PATCH' : 'POST',
    );
    if (saved) setOpen(false);
  }
  async function deactivate(party: TicketParty) {
    if (caps.mfaLevel !== 'aal2') {
      setMfa(true);
      return;
    }
    if (window.confirm('Deactivate ' + party.code + ' for new business?')) {
      const result = await command.run(
        'party-disable',
        ticketPath + '/parties/' + party.id + '/disable',
        {},
      );
      if (result) setOpen(false);
    }
  }
  return (
    <div className="stack">
      <PageHeading
        title={agentsOnly ? 'Agent Info' : 'Customers and suppliers'}
        subtitle={company.legalName}
        actions={
          <>
            {agentsOnly && (
              <Button asChild variant="outline">
                <a href={base + '/ticket-parties'}>Customers and suppliers</a>
              </Button>
            )}
            {manage && (
              <Button
                onClick={() => {
                  edit();
                }}
              >
                <Users size={16} /> {agentsOnly ? 'Add agent' : 'New counterparty'}
              </Button>
            )}
          </>
        }
      />
      <TicketFeedback
        command={command}
        recover={() => {
          setOpen(false);
        }}
      />
      {issue && (
        <Notice title="Check the entered details" tone="error">
          {issue}
        </Notice>
      )}
      {open && (
        <Panel
          title={selected ? 'Edit ' + selected.name : agentsOnly ? 'New agent' : 'New counterparty'}
        >
          <form onSubmit={(event) => void save(event)}>
            <div className="ticket-fields">
              {!agentsOnly && (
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
                <input
                  value={form.code}
                  onChange={(event) => {
                    setForm({ ...form, code: event.target.value.toUpperCase() });
                  }}
                />
              </label>
              <label>
                Name
                <input
                  value={form.name}
                  onChange={(event) => {
                    setForm({ ...form, name: event.target.value });
                  }}
                />
              </label>
              <label>
                Terms in days
                <input
                  inputMode="numeric"
                  value={form.terms}
                  onChange={(event) => {
                    setForm({ ...form, terms: event.target.value });
                  }}
                />
              </label>
              {form.kind !== 'supplier' && (
                <label>
                  Credit limit · {company.baseCurrency}
                  <input
                    inputMode="decimal"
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
                  value={form.phone}
                  onChange={(event) => {
                    setForm({ ...form, phone: event.target.value });
                  }}
                />
              </label>
            </div>
            <div className="ticket-action-row">
              <Button
                type="submit"
                disabled={command.working || Boolean(command.pending && !command.pending.absent)}
              >
                <Save size={15} />
                {caps.mfaLevel === 'aal2' ? 'Save changes' : 'Verify to save'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setOpen(false);
                }}
              >
                Close
              </Button>
              {selected?.active && (
                <Button type="button" variant="outline" onClick={() => void deactivate(selected)}>
                  Deactivate
                </Button>
              )}
            </div>
          </form>
        </Panel>
      )}
      <Panel title="Find counterparties">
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
      {list.error && <Failure error={list.error} />}
      {list.data && (
        <Panel title="Accounts">
          <div className="table-region" tabIndex={0} aria-label="Counterparty accounts">
            <table>
              <thead>
                <tr>
                  <th>Counterparty</th>
                  <th>Type</th>
                  <th>Terms</th>
                  <th>State</th>
                  <th className="amount">Balance</th>
                  <th className="amount">Credit limit</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {(agentsOnly
                  ? list.data.customers.filter((p) => p.kind === 'agent')
                  : [...list.data.customers, ...list.data.suppliers]
                ).map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.name}
                      <br />
                      <small>{p.code}</small>
                    </td>
                    <td>{p.kind === 'agent' ? 'B2B agent' : p.kind}</td>
                    <td>{p.termsDays} days</td>
                    <td>{p.active ? 'Active' : 'Inactive'}</td>
                    <td className="amount">{exact(p.outstanding)}</td>
                    <td className="amount">
                      {p.creditLimit === null ? '—' : exact(p.creditLimit)}
                    </td>
                    <td>
                      <div className="actions">
                        {caps.permissions.includes('travel.reporting.read') && (
                          <a className="text-link" href={base + '/ticket-dashboard/' + p.id}>
                            Statement
                          </a>
                        )}
                        {manage && (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              edit(p);
                            }}
                          >
                            Edit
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
      {mfa && (
        <Authenticator
          generation={generation}
          onClose={() => {
            setMfa(false);
          }}
          onVerified={async () => {
            await query.invalidateQueries({ queryKey: ['permissions'] });
            setMfa(false);
          }}
        />
      )}
    </div>
  );
}
