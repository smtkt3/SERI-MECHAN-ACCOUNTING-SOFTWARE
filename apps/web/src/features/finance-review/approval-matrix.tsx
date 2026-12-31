'use client';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import { StaffMatrix, type StaffEditor } from './staff-matrix';
import { match, resolveApproval } from './staff-decision';
export { resolveApproval } from './staff-decision';
import type { ApprovalMode, PaymentApprovalSettings, PaymentApprovalRule } from '@erp/contracts';
import { exact } from '@/shared/format';
import './approval-matrix.css';

type Kind = PaymentApprovalRule['kind'];
type Labels = Record<Kind, string>;
type Restriction = NonNullable<PaymentApprovalRule['restrictions']>[number];
const modes = {
  standard:
    'Owners and staff post directly within their assigned access. Draft and view permissions stay limited.',
  custom: 'Set limits and reviews by transaction, person, role and branch.',
  strict: 'Require independent review for every supported posting, including the owner.',
};
export function modeName(mode: ApprovalMode) {
  return { standard: 'Approval OFF', custom: 'Custom', strict: 'Strict' }[mode];
}
const mandatory = [
  ['Journal reversals', 'Independent review', 'Journal reviewer'],
  ['Payroll accruals and payouts', 'Independent review', 'Payroll workflow'],
  ['Customer credit returns', 'Independent review', 'Credit reviewer'],
  ['Custom service vouchers', 'Independent review', 'Service voucher workflow'],
  ['Receipt corrections', 'Risk-based review', 'Receipt controls'],
] as const;

export function ApprovalMatrix({
  policy,
  labels,
  rules,
  busy,
  dirty,
  canEdit,
  activate,
  saveAlerts,
  ...editor
}: StaffEditor & {
  policy: PaymentApprovalSettings;
  labels: Labels;
  rules: PaymentApprovalRule[];
  busy: boolean;
  dirty: boolean;
  canEdit: boolean;
  activate: (next: ApprovalMode) => void;
  saveAlerts: (kinds: Kind[]) => void;
}) {
  const current = policy.mode ?? (policy.enabled ? 'custom' : 'standard');
  const [mode, select] = useState(current);
  const [confirm, ask] = useState(false);
  const savedAlerts = policy.offAlerts?.kinds ?? [];
  const [alerts, setAlerts] = useState<Kind[]>(savedAlerts);
  const changed =
    alerts.length !== savedAlerts.length || alerts.some((k) => !savedAlerts.includes(k));
  const editingAlerts =
    !policy.offAlerts?.matrix && mode === 'standard' && current === 'standard' && canEdit;
  const [who, pick] = useState(policy.ownership?.userId);
  const [branch, setBranch] = useState('');
  const member = policy.members?.find((m) => m.id === who) ?? policy.members?.[0];
  const staff = (id: string | null) => policy.staff.find((s) => s.id === id)?.name;
  const note = changed
    ? 'Save or discard your staff alert changes before switching.'
    : policy.openCount
      ? 'Resolve ' + String(policy.openCount) + ' open requests before changing mode.'
      : dirty
        ? 'Save your rules and templates before switching.'
        : mode !== 'standard' && rules.some((r) => !r.primaryId)
          ? 'Save all reviewer assignments before activating this mode.'
          : '';
  function reviewer(rule: PaymentApprovalRule) {
    const primary =
      rule.assignment && member && match(member, branch, rule.assignment)
        ? rule.assignment.reviewerId
        : rule.primaryId;
    const first = primary === who ? rule.fallbackId : primary;
    return staff(first) ?? (primary ? 'Needs backup' : 'Unassigned');
  }
  return (
    <div className="stack am">
      <div className="am-row">
        <strong>Approval mode</strong>
        <span className="approval-state" data-state="posted">
          {modeName(current)}
          {current !== 'standard' && ' active'}
        </span>
      </div>
      <div className="am-modes" role="radiogroup" aria-label="Preview approval mode">
        {(Object.keys(modes) as ApprovalMode[]).map((key) => (
          <label key={key} data-checked={mode === key}>
            <span>
              <input
                type="radio"
                name="mode-preview"
                checked={mode === key}
                onChange={() => {
                  select(key);
                  ask(false);
                }}
              />
              {modeName(key)}
            </span>
            <small>{modes[key]}</small>
          </label>
        ))}
      </div>
      <div className="am-row">
        <strong>
          {mode === current && !dirty ? 'Approval Matrix' : modeName(mode) + ' preview'}
        </strong>
        <label>
          Staff member
          <select
            value={member?.id ?? ''}
            onChange={(e) => {
              pick(e.target.value);
            }}
          >
            {policy.members?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.id === policy.ownership?.userId ? ' · Owner' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          Branch
          <select
            value={branch}
            onChange={(e) => {
              setBranch(e.target.value);
            }}
          >
            <option value="">All branches</option>
            {policy.targets?.branch.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {member && mode === 'custom' && (
        <StaffMatrix
          key={member.id}
          {...editor}
          member={member}
          rules={rules}
          policy={policy}
          branch={branch}
          labels={labels}
          disabled={!canEdit || busy}
        />
      )}
      {member && mode !== 'custom' && (
        <div className="table-region">
          <table aria-label="Approval Matrix">
            <thead>
              <tr>
                <th>Transaction</th>
                <th>{modeName(mode)} decision</th>
                <th>First reviewer</th>
                <th>Second review from</th>
                <th>{editingAlerts ? 'Notify me for staff' : 'Notification'}</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const result = resolveApproval(policy, member, branch, r, mode);
                const routed = mode !== 'standard' && !['Direct', 'No access'].includes(result);
                return (
                  <tr key={r.kind}>
                    <th scope="row">{labels[r.kind]}</th>
                    <td>
                      <span className="am-result" data-value={result}>
                        {result}
                      </span>
                    </td>
                    <td>{routed ? reviewer(r) : '—'}</td>
                    <td>
                      {routed && r.secondFrom
                        ? policy.currency +
                          ' ' +
                          exact(r.secondFrom) +
                          ' · ' +
                          (staff(r.secondId) ?? 'Unassigned')
                        : '—'}
                    </td>
                    <td>
                      {editingAlerts ? (
                        <label className="inline-flex items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label={labels[r.kind] + ' staff posting alert'}
                            checked={alerts.includes(r.kind)}
                            disabled={busy}
                            onChange={(event) => {
                              const enabled = event.currentTarget.checked;
                              setAlerts((previous) =>
                                enabled
                                  ? [...previous, r.kind]
                                  : previous.filter((k) => k !== r.kind),
                              );
                            }}
                          />
                          Inbox
                        </label>
                      ) : routed ? (
                        r.emailEnabled ? (
                          'Email + inbox'
                        ) : (
                          'Inbox'
                        )
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editingAlerts && (
        <div className="am-row">
          <span>
            Alert me after staff post selected transactions. These alerts never delay posting.
          </span>
          {changed && (
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => {
                setAlerts(savedAlerts);
              }}
            >
              Discard
            </Button>
          )}
          <Button
            type="button"
            disabled={busy || !changed}
            onClick={() => {
              saveAlerts(alerts);
            }}
          >
            Save staff alerts
          </Button>
        </div>
      )}
      <small>
        Direct requires posting rights, valid accounts and an open period. Limits use total debits.
        All branches shows the most restrictive branch limit. Email requires a verified sender.
      </small>
      <details>
        <summary>Additional financial controls · {mandatory.length}</summary>
        <div className="table-region">
          <table>
            <thead>
              <tr>
                <th>Transaction</th>
                <th>Requirement</th>
                <th>Handled by</th>
              </tr>
            </thead>
            <tbody>
              {mandatory.map(([name, requirement, where]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>{mode === 'strict' ? 'Independent review' : requirement}</td>
                  <td>{where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {mode === 'standard' && (
        <small>
          Everyone confirms the amount and reason before posting a refund or supplier payment
          correction. Direct postings appear in Approval History.
        </small>
      )}
      {mode === 'strict' && (
        <div className="ac-confirm">
          Advances, credit applications, post-sale ancillaries and reissues each require independent
          review. Balances and ticket details change only after final approval.
        </div>
      )}
      {canEdit && (
        <div className="am-row">
          <span>
            {note ||
              (confirm
                ? 'Confirm this change for everyone in the company.'
                : 'Previewing a mode leaves the current rules in place.')}
          </span>
          {confirm && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                ask(false);
              }}
            >
              Cancel
            </Button>
          )}
          <Button
            type="button"
            disabled={mode === current || !!note || busy}
            onClick={() => {
              if (confirm) activate(mode);
              else ask(true);
            }}
          >
            {mode === 'standard'
              ? confirm
                ? 'Confirm Approval OFF'
                : 'Turn approvals off'
              : (confirm ? 'Confirm ' : 'Activate ') + modeName(mode)}
          </Button>
        </div>
      )}
    </div>
  );
}

export function Restrictions({
  policy,
  rules,
  labels,
  disabled,
  update,
}: {
  policy: PaymentApprovalSettings;
  rules: PaymentApprovalRule[];
  labels: Labels;
  disabled: boolean;
  update: (kind: Kind, change: Partial<PaymentApprovalRule>) => void;
}) {
  const [kind, choose] = useState<Kind>('payment');
  const items = rules.find((r) => r.kind === kind)?.restrictions ?? [];
  const save = (list: Restriction[]) => {
    update(kind, { restrictions: list.length ? list : undefined });
  };
  return (
    <details>
      <summary>Custom limits by staff, role or branch</summary>
      <p>
        Additional restrictions can only reduce direct authority. Leave the amount blank to require
        review every time. The lowest matching limit applies.
      </p>
      <div className="am-row">
        <label>
          Transaction
          <select
            value={kind}
            onChange={(e) => {
              choose(e.target.value as Kind);
            }}
          >
            {rules.map((r) => (
              <option value={r.kind} key={r.kind}>
                {labels[r.kind]} · {r.restrictions?.length ?? 0}
              </option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          disabled={disabled || items.length >= 100}
          onClick={() => {
            save([...items, { target: 'staff', targetId: '', limit: null }]);
          }}
        >
          Add restriction
        </Button>
      </div>
      {items.map((x, i) => {
        const set = (v: Partial<Restriction>) => {
          save(items.map((y, j) => (i === j ? { ...y, ...v } : y)));
        };
        return (
          <fieldset className="am-row" disabled={disabled} key={kind + '-' + String(i)}>
            <label>
              Scope
              <select
                value={x.target}
                onChange={(e) => {
                  set({ target: e.target.value as Restriction['target'], targetId: '' });
                }}
              >
                <option value="staff">Staff</option>
                <option value="role">Role</option>
                <option value="branch">Branch</option>
              </select>
            </label>
            <label>
              Applies to
              <select
                required
                value={x.targetId}
                onChange={(e) => {
                  set({ targetId: e.target.value });
                }}
              >
                <option value="">Select {x.target}</option>
                {policy.targets?.[x.target].map((y) => (
                  <option
                    value={y.id}
                    key={y.id}
                    disabled={items.some(
                      (v, j) => j !== i && v.targetId === y.id && v.target === x.target,
                    )}
                  >
                    {y.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Review above · {policy.currency}
              <input
                inputMode="decimal"
                pattern="[0-9]+([.][0-9]{1,4})?"
                value={x.limit ?? ''}
                placeholder="Always review"
                onChange={(e) => {
                  set({ limit: e.target.value || null });
                }}
              />
            </label>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                save(items.filter((_, j) => i !== j));
              }}
            >
              Remove
            </Button>
          </fieldset>
        );
      })}
    </details>
  );
}
