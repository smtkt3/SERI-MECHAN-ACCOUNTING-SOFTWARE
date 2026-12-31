'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Crown, UserPlus, ShieldCheck } from 'lucide-react';
import { Button } from '@erp/ui/button';
import {
  companyOwnerCommandSchema,
  ownerPostingKinds,
  transactionAssured,
  type CompanyOwnership,
  type OwnerPostingPolicy,
} from '@erp/contracts';
import { useCompany } from '@/entities/company-session';
import { Failure, Notice, Panel } from '@/shared/ui';
import { erp } from '@/shared/api';
import { Authenticator } from '../auth/authenticator';
import { paymentApprovalsPath } from './approval-notifications';
import './company-owner.css';

const titles = {
  payment: 'Payments & expenses',
  contra: 'Cash transfers',
  journal: 'Manual journals',
  supplier_payment: 'Supplier payments',
  supplier_bill: 'Hotel & incentive invoices',
  receive: 'Receive Voucher',
  receipt: 'Ticket collections',
  sale: 'Ticket sales',
};
type Kind = keyof OwnerPostingPolicy;
type Gate = OwnerPostingPolicy[Kind]['owner'];

export function OwnerSummary({ info }: { info: CompanyOwnership }) {
  const used = info.active + info.reserved;
  return (
    <div className="owner-summary">
      <div>
        <Crown size={18} />
        <span>
          Company Owner
          <strong>
            {info.name}
            {info.isOwner ? ' · You' : ''}
          </strong>
        </span>
      </div>
      <div>
        <UserPlus size={18} />
        <span>
          Staff seats
          <strong>
            {info.seats === null
              ? String(info.active) + ' active · Standalone'
              : String(used) + ' of ' + String(info.seats) + ' used'}
          </strong>
        </span>
      </div>
      <div>
        <ShieldCheck size={18} />
        <span>
          Invitations
          <strong>
            {info.reserved} reserved
            {info.seats !== null
              ? ' · ' + String(Math.max(0, info.seats - used)) + ' available'
              : ''}
          </strong>
        </span>
      </div>
    </div>
  );
}

export function CompanyOwnerPanel({
  enabled,
  info,
  currency,
  reload,
}: {
  enabled: boolean;
  info: CompanyOwnership;
  currency: string;
  reload: () => Promise<unknown>;
}) {
  const { caps, generation, scope, refreshAfterChange, timezone } = useCompany();
  const [policy, setPolicy] = useState(info.policy);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [verify, setVerify] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const [confirm, setConfirm] = useState('');
  const cache = useQueryClient();
  const manage = caps.permissions.includes('accounting.posting_config.manage');
  const editable = manage && info.isOwner;
  const changed = JSON.stringify(policy) !== JSON.stringify(info.policy);
  const describe = (gate: Gate) =>
    gate.mode === 'review'
      ? 'Always review'
      : gate.mode === 'direct'
        ? 'Direct'
        : 'Up to ' + currency + ' ' + gate.limit;
  const changes = ownerPostingKinds.flatMap((kind) =>
    (['owner', 'staff'] as const).flatMap((person) => {
      const before = describe(info.policy[kind][person]);
      const after = describe(policy[kind][person]);
      if (info.configured && before === after) return [];
      return [
        titles[kind] +
          ' · ' +
          (person === 'owner' ? 'Owner' : 'Staff') +
          ' · ' +
          (info.configured ? before + ' → ' : '') +
          after,
      ];
    }),
  );
  const format = (val: string) =>
    new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(new Date(val));
  const invalid = !companyOwnerCommandSchema.safeParse({
    action: 'configure',
    policy,
    expectedVersion: info.version,
  }).success;
  async function save(action: string) {
    if (busy) return;
    const parsed = companyOwnerCommandSchema.safeParse({
      action,
      expectedVersion: info.version,
      ...(action === 'configure' ? { policy } : action === 'nominate' ? { successor: target } : {}),
    });
    if (!parsed.success) return;
    if (!transactionAssured(caps.mfaLevel, caps.authenticator)) {
      setVerify(true);
      return;
    }
    setBusy(true);
    setFailure(undefined);
    try {
      await erp(
        generation,
        paymentApprovalsPath + '/settings',
        scope,
        {},
        { method: 'POST', body: parsed.data },
      );
      await refreshAfterChange(paymentApprovalsPath, true);
      await cache.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes('accounting/journal-workflows/direct'),
      });
      await reload();
    } catch (error) {
      setFailure(error);
    } finally {
      setBusy(false);
    }
  }
  function field(kind: Kind, person: 'owner' | 'staff') {
    const value = policy[kind][person];
    const label = titles[kind] + ' · ' + (person === 'owner' ? 'Owner' : 'Staff');
    const update = (gate: Gate) => {
      setConfirm('');
      setPolicy({ ...policy, [kind]: { ...policy[kind], [person]: gate } });
    };
    return (
      <td>
        <div className="owner-gate">
          <select
            className="input"
            aria-label={label}
            disabled={!editable || busy}
            value={value.mode}
            onChange={(e) => {
              update(
                e.target.value === 'limit'
                  ? { mode: 'limit', limit: '' }
                  : { mode: e.target.value === 'direct' ? 'direct' : 'review' },
              );
            }}
          >
            <option value="direct">Direct</option>
            <option value="limit">Up to limit</option>
            <option value="review">Always review</option>
          </select>
          {value.mode === 'limit' && (
            <input
              className="input"
              aria-label={label + ' limit'}
              aria-invalid={
                !/^[0-9]+([.][0-9]{1,4})?$/.test(value.limit) || !/[1-9]/.test(value.limit)
              }
              placeholder={currency}
              inputMode="decimal"
              value={value.limit}
              disabled={!editable || busy}
              onChange={(e) => {
                update({ mode: 'limit', limit: e.target.value });
              }}
            />
          )}
        </div>
      </td>
    );
  }
  return (
    <Panel title="Company Owner & Custom posting limits">
      <div className="panel-body stack">
        <OwnerSummary info={info} />
        <div className="muted">
          {info.configured
            ? (enabled ? 'Active controls' : 'Saved for Custom mode') +
              ' · Version ' +
              String(info.version)
            : 'Suggested controls · Existing rules apply until published'}{' '}
          · Direct posting requires existing role and account permissions. Limits use the total
          debit per entry in {currency}.
        </div>
        <div className="table-region">
          <table className="owner-matrix" aria-label="Posting authority">
            <thead>
              <tr>
                <th>Transaction</th>
                <th>Company Owner</th>
                <th>Staff</th>
              </tr>
            </thead>
            <tbody>
              {ownerPostingKinds.map((kind) => (
                <tr key={kind}>
                  <th scope="row">{titles[kind]}</th>
                  {field(kind, 'owner')}
                  {field(kind, 'staff')}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="muted">
          Above the limit, save a draft for independent review. Refunds, reversals, supplier
          corrections and payroll keep their separate checks. Ticket sales and collection limits
          apply separately.
        </div>
        {invalid && <Notice title="Enter a positive amount for each limit." tone="error" />}
        {editable ? (
          <div className="actions">
            <Button
              disabled={invalid || busy || !!info.transfer || (!changed && info.configured)}
              onClick={() => {
                setConfirm('configure');
              }}
            >
              Review changes
            </Button>
            {changed && (
              <Button
                disabled={busy}
                onClick={() => {
                  setPolicy(info.policy);
                  setConfirm('');
                }}
              >
                Discard
              </Button>
            )}
          </div>
        ) : (
          <div className="muted">Only the Company Owner can publish changes.</div>
        )}
        {manage && info.transfer && (
          <div className="actions">
            Transfer to {info.transfer.name} · Expires {format(info.transfer.expires)}
            {info.transfer.canAccept && (
              <Button
                disabled={busy}
                onClick={() => {
                  setConfirm('accept');
                }}
              >
                Accept ownership
              </Button>
            )}
            {editable && (
              <Button
                disabled={busy}
                onClick={() => {
                  setConfirm('cancel');
                }}
              >
                Cancel transfer
              </Button>
            )}
          </div>
        )}
        {editable && !info.transfer && !info.subscribed && (
          <details>
            <summary>Transfer ownership</summary>
            <p>
              Choose another active administrator. They have 24 hours to accept. Personal posting
              permissions stay with each account and require a separate review.
            </p>
            {info.candidates.length ? (
              <div className="actions">
                <select
                  className="input"
                  aria-label="Next owner"
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setConfirm('');
                  }}
                >
                  <option value="">Choose administrator</option>
                  {info.candidates.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
                <Button
                  disabled={!target || busy || changed}
                  onClick={() => {
                    setConfirm('nominate');
                  }}
                >
                  Nominate owner
                </Button>
              </div>
            ) : (
              <p>No other eligible administrator in this company.</p>
            )}
          </details>
        )}
        {confirm && (
          <div className="owner-confirm">
            {confirm === 'configure' && (
              <ul className="owner-changes">
                {changes.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
            <strong>
              {confirm === 'configure'
                ? enabled
                  ? 'Publish these controls for new posting decisions?'
                  : 'Save these controls without enabling approvals?'
                : confirm === 'accept'
                  ? 'Take responsibility for staff and approval rules?'
                  : confirm === 'nominate'
                    ? 'Send ownership to the selected administrator for acceptance?'
                    : 'Withdraw this transfer?'}
            </strong>
            <div className="actions">
              <Button disabled={busy} onClick={() => void save(confirm)}>
                <Check size={15} />
                {busy ? 'Saving…' : 'Confirm'}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  setConfirm('');
                }}
              >
                Back
              </Button>
            </div>
          </div>
        )}
        {failure !== undefined && failure !== null && <Failure error={failure} />}
        {verify && (
          <Authenticator
            generation={generation}
            onVerified={async () => {
              await refreshAfterChange(paymentApprovalsPath, true);
              setVerify(false);
            }}
            onClose={() => {
              setVerify(false);
            }}
          />
        )}
        {!!info.changes.length && (
          <details>
            <summary>Ownership & policy history</summary>
            {info.changes.map((change) => (
              <p key={change.version}>
                v{change.version} · {format(change.at)} · {change.name} ·{' '}
                {
                  (
                    {
                      enrol: 'Owner assigned',
                      configure: 'Posting rules saved',
                      nominate: 'Transfer requested',
                      accept: 'Ownership accepted',
                      cancel: 'Transfer cancelled',
                    } as Record<string, string>
                  )[change.action]
                }
              </p>
            ))}
          </details>
        )}
      </div>
    </Panel>
  );
}
