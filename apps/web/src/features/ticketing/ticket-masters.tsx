'use client';
import { useState, type SubmitEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Save } from 'lucide-react';
import {
  ticketMasterCreateSchema,
  type AccountDto,
  type OffsetPaginatedResult,
  type TicketMasterEntry,
  type TicketMasterKind,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Authenticator } from '@/features/auth/authenticator';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import { TicketFeedback, ticketPath, useTicketCommand } from './ticketing-data';

export const masterTitles: Record<TicketMasterKind, string> = {
  carrier: 'Carriers Info',
  route: 'Route Info',
  sector: 'Sectors Info',
  source: 'Sources Info',
};

const empty = { code: '', name: '', sector: '' };

export function TicketMasterCatalog({ kind }: { kind: TicketMasterKind }) {
  const { caps, company, generation } = useCompany();
  const query = useQueryClient();
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(empty);
  const [issue, setIssue] = useState('');
  const [editing, setEditing] = useState(false);
  const [mfa, setMfa] = useState(false);
  const path = ticketPath + '/masters';
  const command = useTicketCommand('master-' + kind, path + '/operations/');
  const catalog = useCompanyQuery<TicketMasterEntry[]>(path, { kind, search: search.trim() });
  const sectors = useCompanyQuery<TicketMasterEntry[]>(
    path,
    { kind: 'sector' },
    kind === 'route' && editing,
  );
  const manage = caps.permissions.includes('travel.master.manage');
  const subject = kind.charAt(0).toUpperCase() + kind.slice(1);

  function close() {
    setEditing(false);
    setForm(empty);
    setIssue('');
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssue('');
    const parsed = ticketMasterCreateSchema.safeParse({
      operationId: crypto.randomUUID(),
      kind,
      code: form.code,
      name: form.name,
      ...(kind === 'route' && { sector: form.sector }),
    });
    if (!parsed.success) {
      setIssue(parsed.error.issues[0]?.message ?? 'Check the entered fields.');
      return;
    }
    if (caps.mfaLevel !== 'aal2') {
      setMfa(true);
      return;
    }
    if (await command.run('master-create', path, parsed.data)) close();
  }

  return (
    <div className="stack ticket-master-page">
      <PageHeading
        title={masterTitles[kind]}
        subtitle={company.legalName}
        actions={
          manage && (
            <Button
              onClick={() => {
                setEditing(true);
              }}
            >
              <Plus size={16} /> Add {kind}
            </Button>
          )
        }
      />
      <TicketFeedback command={command} recover={close} />
      {issue && (
        <Notice title="Check the entered details" tone="error">
          {issue}
        </Notice>
      )}
      {editing && (
        <Panel title={'New ' + kind}>
          <form onSubmit={(event) => void save(event)}>
            <div className="ticket-fields">
              <label>
                {subject} code
                <input
                  required
                  maxLength={40}
                  value={form.code}
                  onChange={(event) => {
                    setForm({ ...form, code: event.target.value.toUpperCase() });
                  }}
                />
              </label>
              <label>
                {subject} name
                <input
                  required
                  maxLength={80}
                  value={form.name}
                  onChange={(event) => {
                    setForm({ ...form, name: event.target.value });
                  }}
                />
              </label>
              {kind === 'route' && (
                <label>
                  Sector
                  <input
                    required
                    maxLength={80}
                    list="master-sector-options"
                    value={form.sector}
                    onChange={(event) => {
                      setForm({ ...form, sector: event.target.value });
                    }}
                  />
                  <datalist id="master-sector-options">
                    {sectors.data?.map((entry) => (
                      <option key={entry.id} value={entry.name} />
                    ))}
                  </datalist>
                </label>
              )}
            </div>
            <div className="ticket-action-row">
              <Button
                type="submit"
                disabled={command.working || Boolean(command.pending && !command.pending.absent)}
              >
                <Save size={16} /> {caps.mfaLevel === 'aal2' ? 'Save ' + kind : 'Verify to save'}
              </Button>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
            </div>
          </form>
        </Panel>
      )}
      <Panel title={subject + ' list'}>
        <div className="ticket-inset">
          <label>
            Search by code or name
            <input
              maxLength={80}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </label>
        </div>
        {catalog.error && <Failure error={catalog.error} />}
        {catalog.isPending && <Notice title="Loading master entries" />}
        {catalog.data?.length === 0 && (
          <p className="ticket-inset muted">
            {search ? 'No matching records.' : 'No master entries yet.'}
          </p>
        )}
        {Boolean(catalog.data?.length) && (
          <div className="table-region" tabIndex={0} aria-label={subject + ' list'}>
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  {kind === 'route' && <th>Sector</th>}
                </tr>
              </thead>
              <tbody>
                {catalog.data?.map((entry) => (
                  <tr key={entry.id}>
                    <td>{entry.code}</td>
                    <td>{entry.name}</td>
                    {kind === 'route' && <td>{entry.sector}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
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
            await query.invalidateQueries({ queryKey: ['permissions'] });
            setMfa(false);
          }}
        />
      )}
    </div>
  );
}

export function TicketMasterAccounts() {
  const { company } = useCompany();
  const [search, setSearch] = useState('');
  const accounts = useCompanyQuery<OffsetPaginatedResult<AccountDto>>('accounting/accounts', {
    limit: '100',
    ...(search.trim() && { search: search.trim() }),
  });
  return (
    <div className="stack ticket-master-page">
      <PageHeading title="Account" subtitle={company.legalName} />
      <Panel title="Chart of accounts">
        <div className="ticket-inset">
          <label>
            Search by account code or name
            <input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
          </label>
        </div>
        {accounts.error && <Failure error={accounts.error} />}
        {accounts.isPending && <Notice title="Loading accounts" />}
        {accounts.data?.items.length === 0 && (
          <p className="ticket-inset muted">No matching accounts.</p>
        )}
        {Boolean(accounts.data?.items.length) && (
          <div className="table-region" tabIndex={0} aria-label="Chart of accounts">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Classification</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {accounts.data?.items.map((account) => (
                  <tr key={account.id}>
                    <td>{account.code}</td>
                    <td>{account.name}</td>
                    <td>{account.classification}</td>
                    <td>{account.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
