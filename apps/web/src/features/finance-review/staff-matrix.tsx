'use client';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import {
  paymentApprovalKinds,
  staffDecisionSchema,
  type ApprovalTemplate,
  type ApprovalMember,
  type PaymentApprovalRule,
  type PaymentApprovalSettings,
  type StaffDecision,
} from '@erp/contracts';
import { exact } from '@/shared/format';
import {
  applyTemplate,
  assignRule,
  personal,
  resolveApproval,
  simulate,
  spent,
  validCap,
  type Labels,
  type Kind,
} from './staff-decision';

export interface StaffEditor {
  change: (next: PaymentApprovalRule[]) => void;
  templates: ApprovalTemplate[];
  setTemplates: (next: ApprovalTemplate[]) => void;
}
type Props = StaffEditor & {
  member: ApprovalMember;
  labels: Labels;
  policy: PaymentApprovalSettings;
  branch: string;
  rules: PaymentApprovalRule[];
  disabled: boolean;
};
const builtins: ApprovalTemplate[] = [
  {
    name: 'Independent review',
    decisions: Object.fromEntries(
      paymentApprovalKinds.map((k) => [k, { mode: 'review' as const }]),
    ),
  },
  {
    name: 'Ticketing desk',
    decisions: {
      payment: { mode: 'review' },
      journal: { mode: 'review' },
      contra: { mode: 'review' },
      supplier_payment: { mode: 'review' },
      supplier_bill: { mode: 'review' },
      apply: { mode: 'review' },
      reissue: { mode: 'review' },
    },
  },
  { name: 'Company defaults', decisions: {} },
];
export function StaffMatrix({
  member,
  policy,
  branch,
  rules,
  change,
  labels,
  templates,
  setTemplates,
  disabled,
}: Props) {
  const [template, pick] = useState('');
  const [title, name] = useState('');
  const [note, notify] = useState('');
  const [kind, choose] = useState<Kind>('payment');
  const [amount, enter] = useState('');
  const list = [...builtins, ...templates];
  const match = list.find((t) => t.name === template);
  const selected = rules.find((r) => r.kind === kind);
  function saveTemplate() {
    const value = title.trim();
    if (!value || list.some((x) => x.name.toLowerCase() === value.toLowerCase())) {
      notify('Use a unique template name.');
      return;
    }
    const decisions: ApprovalTemplate['decisions'] = {};
    for (const rule of rules) {
      const v = personal(rule, member.id);
      if (!v) continue;
      if (!staffDecisionSchema.safeParse(v).success) {
        notify('Check limits before saving this template.');
        return;
      }
      decisions[rule.kind] = v;
    }
    if (!Object.keys(decisions).length) {
      notify('Choose at least one personal rule.');
      return;
    }
    setTemplates([...templates, { name: value, decisions }]);
    pick(value);
    name('');
    notify('Template added to this draft. Save routing to keep it.');
  }
  return (
    <section className="staff-matrix stack" aria-label="Staff Approval Matrix">
      <div className="am-row">
        <strong>Staff Approval Matrix · {member.name}</strong>
        <small>
          Posted today · {policy.usageDay ?? 'Company day'} · {policy.currency}
        </small>
      </div>
      <div className="am-row matrix-tools">
        <label>
          Template
          <select
            aria-label="Approval template"
            value={template}
            disabled={disabled}
            onChange={(e) => {
              pick(e.target.value);
              notify('');
            }}
          >
            <option value="">Choose a template</option>
            {list.map((t) => (
              <option key={t.name}>{t.name}</option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !match}
          onClick={() => {
            if (match) {
              change(applyTemplate(rules, member, match));
              notify(
                'Personal rules replaced in this draft. Review the effective decisions before saving.',
              );
            }
          }}
        >
          Apply template
        </Button>
        {match && templates.includes(match) && (
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              setTemplates(templates.filter((t) => t !== match));
              pick('');
              notify('Template removed from draft. Staff assignments are unchanged.');
            }}
          >
            Remove template
          </Button>
        )}
        <label>
          New template
          <input
            value={title}
            placeholder="Template name"
            maxLength={48}
            disabled={disabled}
            onChange={(e) => {
              name(e.target.value);
              notify('');
            }}
          />
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !title.trim() || templates.length >= 30}
          onClick={saveTemplate}
        >
          Save as template
        </Button>
      </div>
      {note && <small role="status">{note}</small>}
      <small>
        Personal rules replace the company default. Permissions and tighter restrictions still
        apply. Refunds and supplier payment corrections inherit independent review. A template
        replaces this person’s editable rules. Unspecified rows inherit defaults.
      </small>
      <small>
        {policy.offAlerts?.matrix
          ? 'Owner alerts use Notification Settings for all modes.'
          : 'Notify owner applies to all staff. Set personal alerts under Notification Settings.'}
      </small>
      <div className="table-region">
        <table aria-label="Approval Matrix">
          <thead>
            <tr>
              <th>Transaction</th>
              <th>Personal rule</th>
              <th>Per posting</th>
              <th>Per day</th>
              <th>Posted today</th>
              <th>Effective decision</th>
              {!policy.offAlerts?.matrix && <th>Notify owner</th>}
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => {
              const editable = member.direct.includes(r.kind) && member.submit.includes(r.kind);
              const value = personal(r, member.id);
              const result = resolveApproval(policy, member, branch, r, 'custom');
              const label = labels[r.kind];
              function set(next?: StaffDecision) {
                change(rules.map((x) => (x.kind === r.kind ? assignRule(x, member.id, next) : x)));
              }
              const daily = value && value.mode !== 'review' ? value.dailyLimit : undefined;
              return (
                <tr key={r.kind}>
                  <th scope="row">{label}</th>
                  <td>
                    {editable ? (
                      <select
                        value={value?.mode ?? 'inherit'}
                        disabled={disabled}
                        aria-label={label + ' personal rule'}
                        onChange={(e) => {
                          const v = e.target.value;
                          set(
                            v === 'inherit'
                              ? undefined
                              : v === 'limit'
                                ? { mode: 'limit', limit: '', dailyLimit: daily }
                                : v === 'direct'
                                  ? { mode: 'direct', dailyLimit: daily }
                                  : { mode: 'review' },
                          );
                        }}
                      >
                        <option value="inherit">Inherit</option>
                        <option value="direct">Direct</option>
                        <option value="limit">Above limit</option>
                        <option value="review">Always review</option>
                      </select>
                    ) : value ? (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => {
                          set();
                        }}
                      >
                        Reset to inherit
                      </Button>
                    ) : (
                      <small>By permission</small>
                    )}
                  </td>
                  <td>
                    {editable && value?.mode === 'limit' ? (
                      <input
                        aria-label={label + ' per posting'}
                        inputMode="decimal"
                        placeholder="Required"
                        disabled={disabled}
                        value={value.limit}
                        aria-invalid={!validCap(value.limit)}
                        onChange={(e) => {
                          set({ ...value, limit: e.target.value });
                        }}
                      />
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    {editable && value && value.mode !== 'review' ? (
                      <input
                        aria-label={label + ' per day'}
                        inputMode="decimal"
                        placeholder="No cap"
                        disabled={disabled}
                        value={daily ?? ''}
                        aria-invalid={daily !== undefined && !validCap(daily)}
                        onChange={(e) => {
                          set({ ...value, dailyLimit: e.target.value || undefined });
                        }}
                      />
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{exact(spent(policy, member.id, r.kind))}</td>
                  <td>
                    <span className="am-result" data-value={result}>
                      {result}
                    </span>
                  </td>
                  {!policy.offAlerts?.matrix && (
                    <td>
                      <input
                        type="checkbox"
                        aria-label={label + ' notify owner for all staff'}
                        checked={!!r.notifyOwner}
                        disabled={disabled}
                        onChange={(event) => {
                          change(
                            rules.map((row) =>
                              row.kind === r.kind
                                ? { ...row, notifyOwner: event.target.checked }
                                : row,
                            ),
                          );
                        }}
                      />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <small>
        Amounts up to and including the limit can post directly. The daily total includes reviewed
        postings across branches. It resets at company midnight.
      </small>
      <div className="am-row matrix-tools">
        <strong>Simulate approval</strong>
        <label>
          Transaction
          <select
            aria-label="Simulation transaction"
            value={kind}
            onChange={(e) => {
              choose(e.target.value as Kind);
            }}
          >
            {rules.map((r) => (
              <option key={r.kind} value={r.kind}>
                {labels[r.kind]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Journal debits · {policy.currency}
          <input
            aria-label="Simulation amount"
            inputMode="decimal"
            placeholder="0.00"
            value={amount}
            onChange={(e) => {
              enter(e.target.value);
            }}
          />
        </label>
        <output>
          {amount && selected ? simulate(policy, member, branch, selected, amount) : 'Preview only'}
        </output>
      </div>
    </section>
  );
}
