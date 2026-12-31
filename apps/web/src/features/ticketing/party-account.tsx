'use client';

import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  allowsSection,
  CreateAccountRequestSchema,
  type PartyAccount,
  type PartyTransfer,
  type TicketLookups,
  type TicketParty,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { useMasterSave } from '@/features/master-entry/controls';
import { SearchSelect } from '@/shared/search-select';
import { Failure, Panel } from '@/shared/ui';
import { visibleAmount } from '@/shared/format';
import { TicketFeedback, ticketPath, useTicketCommand } from './ticketing-data';

export function controlName(a?: PartyAccount | null) {
  return a ? a.code + ' · ' + a.name : 'No active account';
}

const autoPayable = 'auto';

export function newSupplierPayable(
  directory: Pick<TicketLookups, 'partyControls' | 'supplierAccount'> | undefined,
  selection: string,
  canAssign: boolean,
  canCreate: boolean,
) {
  const config = directory?.partyControls;
  const previous = config?.shared.supplier?.id ?? directory?.supplierAccount?.id;
  const ready = canAssign && !!config && !!previous;
  const accounts = ready
    ? config.choices
        .filter((a) => a.kind === 'supplier' && !a.owner && a.id !== previous)
        .map((a) => ({ id: a.id, label: controlName(a), detail: 'Existing payable account' }))
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
    : [];
  const automatic = ready && canCreate;
  const options = automatic
    ? [
        { id: autoPayable, label: 'Create automatically', detail: 'New dedicated payable account' },
        ...accounts,
      ]
    : accounts;
  const value = selection || (automatic ? autoPayable : '');
  const payload =
    automatic && value === autoPayable
      ? { autoCreatePayable: true as const }
      : previous && accounts.some((a) => a.id === value)
        ? { control: { accountId: value, previous, reason: 'Initial dedicated account' } }
        : undefined;
  const message =
    !canAssign || (directory && !config)
      ? 'A company user with supplier and account assignment permissions must create this supplier.'
      : !directory
        ? 'Loading payable accounts…'
        : !previous
          ? 'Set up the company supplier payable control before adding a supplier.'
          : !options.length
            ? 'No unassigned payable account is available. Ask an administrator to create one.'
            : !payload
              ? 'Choose an available payable account.'
              : '';
  return { options, value, payload, message };
}

export function SupplierPayablePicker({
  selection,
  choose,
  suggested,
}: {
  selection: ReturnType<typeof newSupplierPayable>;
  choose: (value: string) => void;
  suggested: string;
}) {
  const hint = useId();
  const { value, payload, message, options } = selection;
  const preview = suggested.trim();
  return (
    <div style={{ gridColumn: 'span 2', minWidth: 0 }}>
      <SearchSelect
        label="Payable account"
        value={value}
        required
        allowClear={false}
        disabled={!options.length}
        options={options}
        onSelect={choose}
        descriptionId={hint}
        invalid={!!value && !payload}
        placeholder="Choose a payable account"
        searchHint="Account code or name"
      />
      <small id={hint} aria-live="polite">
        {message ||
          (payload?.autoCreatePayable ? (
            preview ? (
              <>
                Saving this supplier creates a dedicated payable account named{' '}
                <strong>{preview}</strong>.
              </>
            ) : (
              'The new payable account will use the supplier name.'
            )
          ) : (
            'This account will be reserved for the supplier when you save.'
          ))}
      </small>
    </div>
  );
}

export function PartyAccountPicker({
  directory,
  party,
  kind,
  value,
  choose,
  suggested,
  lock,
}: {
  directory: TicketLookups | undefined;
  party?: TicketParty | undefined;
  kind: TicketParty['kind'];
  value: string;
  choose: (value: string) => void;
  suggested: string;
  lock: (busy: boolean) => void;
}) {
  const { caps } = useCompany();
  const [name, setName] = useState<string>();
  const [created, setCreated] = useState<PartyAccount>();
  const [error, setError] = useState('');
  const create = useMasterSave();
  const payable = kind === 'supplier';
  const label = payable ? 'Payable account' : 'Receivable account';
  const config = directory?.partyControls;
  const shared = config?.shared[kind] ?? (payable ? directory?.supplierAccount : null);
  const old = party?.control;
  const changed = value !== (old?.dedicated ? old.id : '');
  const options = (config?.choices ?? [])
    .filter((a) => a.kind === kind && (!a.owner || a.owner === party?.id))
    .map((a) => ({ id: a.id, label: controlName(a), detail: 'Dedicated' }));
  if (created && !options.some((a) => a.id === created.id))
    options.push({ id: created.id, label: controlName(created), detail: 'New account' });
  if (old?.dedicated && !options.some((a) => a.id === old.id))
    options.push({ id: old.id, label: controlName(old), detail: 'Current' });
  async function add() {
    const body = CreateAccountRequestSchema.safeParse({
      name: name?.trim(),
      description: '',
      classification: payable ? 'liability' : 'asset',
      reportingSubcategory: payable ? 'current_liability' : 'current_asset',
      normalBalance: payable ? 'credit' : 'debit',
      accountSubtype: null,
      isPostingAccount: true,
    });
    if (!body.success) {
      setError(body.error.issues[0]?.message ?? 'Check the account name.');
      return;
    }
    setError('');
    lock(true);
    try {
      const result = await create.saveAccount('accounting/accounts', body.data, 'POST');
      if (result) {
        setCreated(result.saved);
        choose(result.saved.id);
        setName(undefined);
      }
    } finally {
      lock(false);
    }
  }
  if (!config || !shared || old?.pending)
    return (
      <label>
        {label}
        <input readOnly value={controlName(old ?? shared)} />
        {old?.pending && <small>Transfer pending in Approvals</small>}
      </label>
    );
  return (
    <div style={{ gridColumn: 'span 2', minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 210px', minWidth: 0 }}>
          <SearchSelect
            label={label}
            value={value || 'shared'}
            options={[{ id: 'shared', label: 'Shared · ' + controlName(shared) }, ...options]}
            allowClear={false}
            disabled={create.working}
            onSelect={(v) => {
              choose(v === 'shared' ? '' : v);
            }}
          />
        </div>
        {!payable &&
          caps.permissions.includes('accounting.account.create') &&
          allowsSection(caps.sectionAccess, '/master-entry/account', 'create') &&
          name === undefined && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setName(suggested);
                setError('');
              }}
            >
              <Plus size={15} />
              New account
            </Button>
          )}
      </div>
      {name !== undefined && (
        <div style={{ marginTop: 10 }}>
          <label>
            Account name
            <input
              value={name}
              maxLength={140}
              onChange={(e) => {
                setName(e.target.value);
              }}
              disabled={create.working}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void add();
                }
              }}
            />
          </label>
          <small>
            {payable ? 'Current liability · Credit' : 'Current asset · Debit'} · Created immediately
            in Accounts
          </small>
          {error && <div role="alert">{error}</div>}
          <div className="actions">
            <Button
              type="button"
              onClick={() => void add()}
              disabled={create.working || !name.trim()}
            >
              Create and select
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={create.working}
              onClick={() => {
                setName(undefined);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {create.feedback}
      {changed && (
        <div style={{ marginTop: 8 }}>
          {value && (
            <small>
              Dedicated accounts are reserved for this {kind === 'direct' ? 'customer' : kind}.
            </small>
          )}
          {party && (
            <>
              <label>
                Reason for account change
                <input name="controlReason" minLength={3} maxLength={240} required />
              </label>
              <small>
                Open balances stay in the current account until another reviewer approves the
                transfer.
              </small>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function PartyTransfers() {
  const { caps, company } = useCompany();
  const path = ticketPath + '/party-transfers';
  const canReview =
    (!caps.sectionAccess ||
      (caps.sectionAccess.scope !== 'own' &&
        caps.sectionAccess.privateFields.includes('cost') &&
        caps.sectionAccess.privateFields.includes('customerBalance'))) &&
    caps.permissions.includes('accounting.journal.approve') &&
    allowsSection(caps.sectionAccess, '/approvals', 'post');
  const list = useCompanyQuery<PartyTransfer[]>(path, {}, canReview);
  const cmd = useTicketCommand('party-transfer');
  async function decide(item: PartyTransfer, decision: 'approve' | 'reject' | 'withdraw') {
    if (
      decision === 'approve' &&
      !window.confirm('Post this transfer from ' + item.from + ' to ' + item.to + '?')
    )
      return;
    if (
      await cmd.run('transfer-' + decision + '-' + item.id, path, { requestId: item.id, decision })
    )
      await list.refetch();
  }
  if (!canReview) return null;
  if (list.error) return <Failure error={list.error} />;
  return (
    <>
      <TicketFeedback command={cmd} />
      {Boolean(list.data?.length) && (
        <Panel title="Account transfers">
          <div className="table-region">
            <table>
              <thead>
                <tr>
                  <th>Party</th>
                  <th>From</th>
                  <th>To</th>
                  <th>Reason</th>
                  <th>Submitted by</th>
                  <th className="amount">Balance · {company.baseCurrency}</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {list.data?.map((row) => (
                  <tr key={row.id}>
                    <td>
                      {row.name}
                      <br />
                      <small>
                        {row.day} · {row.count} open items
                      </small>
                    </td>
                    <td>{row.from}</td>
                    <td>{row.to}</td>
                    <td>{row.reason}</td>
                    <td>{row.maker}</td>
                    <td className="amount">{visibleAmount(row.balance)}</td>
                    <td>
                      <div className="actions">
                        {row.mine ? (
                          <Button
                            disabled={cmd.working}
                            variant="outline"
                            onClick={() => void decide(row, 'withdraw')}
                          >
                            Withdraw
                          </Button>
                        ) : (
                          <>
                            {caps.permissions.includes('accounting.journal.post') && (
                              <Button
                                disabled={cmd.working}
                                onClick={() => void decide(row, 'approve')}
                              >
                                Approve and post
                              </Button>
                            )}
                            <Button
                              disabled={cmd.working}
                              variant="outline"
                              onClick={() => void decide(row, 'reject')}
                            >
                              Reject
                            </Button>
                          </>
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
    </>
  );
}
