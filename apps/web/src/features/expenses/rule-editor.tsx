'use client';
import { useState } from 'react';
import {
  allowsSection,
  expenseRuleSchema,
  type ExpenseRule,
  type ExpensePlan,
  type TicketLookups,
} from '@erp/contracts';
import { parseFinancialDecimal as dec } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { Save, CalendarDays, Wallet, ArrowRight, Landmark, Clock3 } from 'lucide-react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { DecimalInput } from '@/shared/decimal-input';
import { DateInput } from '@/shared/date-input';
import { Panel } from '@/shared/ui';
import { exact } from '@/shared/format';
import { SearchSelect } from '@/shared/search-select';
import { templates, newRule, preview, fundingMatches } from './model';
import type { Register } from './commitments';
export type SaveMode = 'save' | 'pay' | 'preset';
const groupOf = (name: string) => {
  const n = name.toLowerCase();
  if (/rent|lease/.test(n)) return 'Rent & premises';
  if (/electricity|^water$|internet|phone/.test(n)) return 'Utilities';
  if (/printer|filter|equipment/.test(n)) return 'Equipment';
  if (/software|licence/.test(n)) return 'Subscriptions';
  return name;
};
export function RuleEditor({
  data,
  source,
  editing,
  start,
  actor,
  currency,
  busy,
  onSave,
  close,
  kind,
  preset,
  seed,
}: {
  data: Register;
  source?: ExpensePlan | undefined;
  editing: boolean;
  start: string;
  actor: string;
  currency: string;
  busy: boolean;
  onSave: (rule: ExpenseRule, effective: string, mode: SaveMode) => void;
  close: () => void;
  kind: ExpenseRule['kind'];
  preset: boolean;
  seed?: ExpenseRule | undefined;
}) {
  const { caps } = useCompany();
  const [effective, setEffective] = useState(start);
  const [error, setError] = useState('');
  const [choice, pick] = useState('');
  const [custom, setCustom] = useState(!!source || !!seed);
  const [r, set] = useState<ExpenseRule>(() => {
    const template = source?.rule ?? seed;
    if (!template)
      return { ...newRule(start, actor), kind, count: kind === 'instalment' ? 12 : null };
    return {
      ...template,
      start,
      end: editing ? template.end : null,
      expiry: editing ? template.expiry : null,
      count:
        editing && template.kind === 'instalment' && source
          ? Math.max(
              1,
              data.items.filter(
                (i) =>
                  i.planId === source.id &&
                  i.original >= start &&
                  (i.status === 'open' || i.status === 'skipped'),
              ).length,
            )
          : template.count,
      paidBefore: 0,
      reference: editing ? template.reference : '',
      template: editing && template.template,
    };
  });
  const change = (patch: Partial<ExpenseRule>) => {
    set({ ...r, ...patch });
    setError('');
  };
  const single = r.kind === 'once',
    instalment = r.kind === 'instalment';
  const library = [
    ...data.presets,
    ...data.plans.filter((p) => p.rule.template && p.state !== 'cancelled'),
  ];
  const previous = data.items
    .filter(
      (i) =>
        i.status === 'open' &&
        i.confirmed &&
        i.due <= start &&
        i.rule.category.toLowerCase() === r.category.toLowerCase() &&
        (!r.vendor || i.rule.vendor === r.vendor),
    )
    .at(-1);
  const cats = [
    ...templates.map(groupOf),
    ...library.map((p) => p.rule.category),
    ...data.plans.map((p) => p.rule.category),
  ];
  const lookup = useCompanyQuery<TicketLookups>(
    'travel/ticketing/lookups',
    { supplierDirectory: 'true' },
    caps.permissions.includes('travel.master.read') &&
      allowsSection(caps.sectionAccess, '/master-entry/supplier'),
  );
  const vendors = [
    ...(lookup.data?.suppliers ?? []).map((x) => x.name),
    ...data.plans.map((p) => p.rule.vendor),
    ...library.map((p) => p.rule.vendor),
  ].filter(Boolean);
  const debit = data.accounts.filter(
    (a) =>
      a.classification === 'expense' || (instalment && a.classification === 'liability' && !a.cash),
  );
  const funding = data.accounts.filter((a) => a.cash && fundingMatches(a.subtype, r.method));
  const suggestions = [...library.map((p) => p.rule), ...(previous ? [previous.rule] : [])].filter(
    (x) => x.category.toLowerCase() === r.category.toLowerCase(),
  );
  const suggested = debit.find((a) => suggestions.some((x) => x.accountId === a.id));
  const selected = debit.find((a) => a.id === r.accountId);
  const paidStaff = data.staff.find((s) => s.id === r.assigneeId);
  const schedule = preview(r);
  const valid = expenseRuleSchema.safeParse(r);
  const cash = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/.test(r.amount) ? dec(r.amount) : dec('0');
  const dupe = data.plans.find(
    (p) =>
      p.state !== 'cancelled' &&
      p.id !== source?.id &&
      p.rule.name.toLowerCase() === r.name.trim().toLowerCase() &&
      p.rule.vendor.toLowerCase() === r.vendor.trim().toLowerCase() &&
      p.rule.start === r.start,
  );
  const submit = (mode: SaveMode) => {
    if (!r.name.trim() || !r.category.trim() || (!single && !r.vendor.trim())) {
      setError('Enter a name, category and recurring payee.');
      return;
    }
    if (!cash.gt(0)) {
      setError('Enter a positive amount with up to four decimal places.');
      return;
    }
    if (!selected) {
      setError('Select an eligible expense account.');
      return;
    }
    if (r.fundingId && !funding.some((a) => a.id === r.fundingId)) {
      setError('Choose a payment account that matches the method.');
      return;
    }
    if (!paidStaff || (!paidStaff.hasEmail && r.reminders.length)) {
      setError('Select a responsible employee with an email address or clear the email reminders.');
      return;
    }
    if (!valid.success) {
      setError(
        valid.error.issues
          .map((x) => (x.code === 'custom' ? x.message : 'Check ' + x.path.join(' ')))
          .join(' · '),
      );
      return;
    }
    if (!schedule.dates.length || (editing && r.start < effective)) {
      setError('Check the first payment date, effective date and instalments.');
      return;
    }
    if (mode === 'pay' && (r.kind === 'variable' || !r.vendor.trim() || r.evidence)) {
      setError('Save the schedule, then confirm the bill, payee or evidence before payment.');
      return;
    }
    if (
      dupe &&
      mode !== 'preset' &&
      !editing &&
      !window.confirm(
        'A matching expense already starts on this date. Check the existing bill before paying again. Create another expense?',
      )
    )
      return;
    onSave(valid.data, effective, mode);
  };
  const amount = (
    k: 'amount' | 'deposit' | 'downPayment' | 'financeCharge' | 'budget',
    name: string,
  ) => (
    <label>
      {name}
      <DecimalInput
        required
        value={r[k]}
        onChange={(e) => {
          change({ [k]: e.target.value });
        }}
      />
    </label>
  );
  const money = amount;
  const integer = (
    k: 'interval' | 'count' | 'paidBefore' | 'noticeDays',
    name: string,
    min: number,
    max: number,
  ) => (
    <label>
      {name}
      <input
        type="number"
        min={min}
        max={max}
        value={r[k] ?? ''}
        onChange={(e) => {
          change({ [k]: e.target.valueAsNumber || 0 });
        }}
      />
    </label>
  );
  const field = (
    k: 'name' | 'vendor' | 'category' | 'reference' | 'notes' | 'costCentre' | 'taxTag',
    name: string,
    options?: string[],
  ) => (
    <label>
      {name}
      <input
        aria-required={k === 'name' || k === 'category' || (k === 'vendor' && !single)}
        value={r[k] ?? ''}
        list={options ? 'expense-' + k : undefined}
        placeholder={
          k === 'vendor'
            ? 'Search or type a payee'
            : k === 'category'
              ? 'Choose or type'
              : k === 'name'
                ? 'e.g. Office rent'
                : ''
        }
        maxLength={
          k === 'notes'
            ? 1000
            : k === 'reference'
              ? 100
              : k === 'taxTag' || k === 'costCentre'
                ? 80
                : 120
        }
        onChange={(e) => {
          const v = e.target.value;
          if (k === 'category') setCustom(!!v);
          change({ [k]: v, ...(k === 'name' && !custom ? { category: groupOf(v) } : {}) });
        }}
      />
      {options && (
        <datalist id={'expense-' + k}>
          {[...new Set(options)].map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      )}
    </label>
  );
  const setType = (type: ExpenseRule['kind']) => {
    change({
      kind: type,
      count: type === 'instalment' ? 12 : null,
      end: null,
      paidBefore: 0,
      downPayment: '0',
      financeCharge: '0',
      accountId: selected?.classification === 'liability' ? '' : r.accountId,
    });
  };
  const fromTemplate = (value: string) => {
    pick(value);
    setCustom(false);
    const p = library.find((x) => x.id === value);
    if (p) {
      set({
        ...p.rule,
        start,
        expiry: null,
        end: null,
        reference: '',
        template: false,
        paidBefore: 0,
      });
      setCustom(true);
      return;
    }
    if (!value) return;
    const type =
      r.kind === 'once'
        ? 'once'
        : /instalment|filter/i.test(value)
          ? 'instalment'
          : /electricity|^water$/i.test(value)
            ? 'variable'
            : 'fixed';
    change({
      name: value,
      category: groupOf(value),
      kind: type,
      count: type === 'instalment' ? 12 : null,
      end: null,
      downPayment: '0',
      financeCharge: '0',
      paidBefore: 0,
      frequency: /renewal|insurance/i.test(value) ? 'year' : 'month',
      accountId: '',
    });
  };
  return (
    <form
      noValidate
      className="exp-layout"
      onSubmit={(e) => {
        e.preventDefault();
        submit(preset ? 'preset' : 'save');
      }}
    >
      <Panel
        title={editing ? 'Edit future payments' : preset ? 'New template' : 'New expense'}
        aside={
          <Button variant="outline" onClick={close} disabled={busy}>
            Close
          </Button>
        }
      >
        <div className="expense-editor panel-body exp-compose">
          <fieldset disabled={busy} className="exp-grid">
            {!editing && !preset && (
              <label>
                Start from template
                <select
                  value={choice}
                  onChange={(e) => {
                    fromTemplate(e.target.value);
                  }}
                >
                  <option value="">Choose a template</option>
                  {library.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.rule.name} · Saved
                    </option>
                  ))}
                  {templates.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
            )}
            {field('name', 'Expense name')}
            {field('category', 'Category', cats)}
            {field('vendor', single ? 'Vendor / payee · optional' : 'Vendor / payee', vendors)}
          </fieldset>
          <h3>
            <Clock3 size={15} />
            Payment schedule
          </h3>
          <fieldset disabled={busy} className="exp-grid">
            <label>
              Type
              <select
                value={r.kind}
                onChange={(e) => {
                  setType(e.target.value as ExpenseRule['kind']);
                }}
              >
                <option value="fixed">Fixed recurring</option>
                <option value="variable">Variable recurring</option>
                <option value="instalment">Instalment</option>
                <option value="once">One-time</option>
              </select>
            </label>
            {amount(
              'amount',
              r.kind === 'variable' ? 'Estimated bill' : instalment ? 'Each instalment' : 'Amount',
            )}
            <label>
              {single ? 'Due date' : 'First due date'}
              <DateInput
                type="date"
                value={r.start}
                onChange={(e) => {
                  change({ start: e.target.value });
                }}
              />
            </label>
            {!single && (
              <div className="exp-pair">
                {integer('interval', 'Repeat every', 1, 365)}
                <label>
                  Frequency
                  <select
                    value={r.frequency}
                    onChange={(e) => {
                      change({ frequency: e.target.value as ExpenseRule['frequency'] });
                    }}
                  >
                    {(['day', 'week', 'month', 'year'] as const).map((v) => (
                      <option key={v} value={v}>
                        {v}
                        {r.interval === 1 ? '' : 's'}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {editing && (
              <label>
                Effective date
                <DateInput
                  type="date"
                  value={effective}
                  min={start}
                  onChange={(e) => {
                    setEffective(e.target.value);
                  }}
                />
              </label>
            )}
            {instalment && (
              <>
                {integer('count', 'Total instalments', 1, 1200)}
                {integer('paidBefore', 'Paid before tracking', 0, (r.count ?? 1) - 1)}
                {money('downPayment', 'Down payment')}
                {money('financeCharge', 'Included finance charges')}
              </>
            )}
          </fieldset>
          {previous && (
            <button
              type="button"
              className="text-link"
              onClick={() => {
                change({ amount: previous.amount });
              }}
            >
              Use last bill · {exact(previous.amount)} · {previous.due}
            </button>
          )}
          <h3>
            <Landmark size={15} />
            Accounting
          </h3>
          <fieldset disabled={busy} className="exp-ledger">
            <SearchSelect
              label="Ledger debit"
              required
              placeholder="Select expense account"
              searchHint="Account code or name"
              value={r.accountId}
              options={debit.map((a) => ({
                id: a.id,
                label: a.code + ' · ' + a.name,
                detail: a.classification,
              }))}
              onSelect={(id) => {
                change({ accountId: id });
              }}
            />
            <label>
              Payment method
              <select
                value={r.method}
                onChange={(e) => {
                  change({ method: e.target.value as ExpenseRule['method'], fundingId: null });
                }}
              >
                {['Cash', 'Bank', 'Card', 'Auto-debit'].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <label>
              Default payment account
              <select
                value={r.fundingId ?? ''}
                onChange={(e) => {
                  change({ fundingId: e.target.value || null });
                }}
              >
                <option value="">Choose when paying</option>
                {funding.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
          {suggested && !selected && (
            <button
              type="button"
              className="text-link"
              onClick={() => {
                change({ accountId: suggested.id });
              }}
            >
              Use prior mapping · {suggested.code} · {suggested.name}
            </button>
          )}
          <fieldset disabled={busy} className="exp-owner">
            <label>
              Responsible staff
              <select
                value={r.assigneeId}
                onChange={(e) => {
                  change({ assigneeId: e.target.value, reminders: [] });
                }}
              >
                <option value="">Choose staff</option>
                {data.staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="exp-notify">
              <span>Email reminders</span>
              <div className="expense-actions">
                {([7, 3, 2, 1] as const).map((n) => (
                  <label key={n} className="expense-inline">
                    <input
                      type="checkbox"
                      disabled={!paidStaff?.hasEmail}
                      checked={r.reminders.includes(n)}
                      onChange={(e) => {
                        change({
                          reminders: e.target.checked
                            ? [...r.reminders, n]
                            : r.reminders.filter((x) => x !== n),
                        });
                      }}
                    />
                    {n}d
                  </label>
                ))}
              </div>
            </div>
            {!single && !instalment && (
              <label>
                End date · optional
                <DateInput
                  type="date"
                  value={r.end ?? ''}
                  min={r.start}
                  onChange={(e) => {
                    change({ end: e.target.value || null });
                  }}
                />
              </label>
            )}
          </fieldset>
          {!paidStaff?.hasEmail && <small>Email reminders need a staff email address.</small>}
          <details open={r.allocation.length > 0 || undefined}>
            <summary>
              Branch allocation ·{' '}
              {r.allocation.length ? String(r.allocation.length) + ' selected' : 'Company-wide'}
            </summary>
            <div className="expense-actions">
              {r.allocation.map((b, n) => (
                <div className="expense-actions" key={n}>
                  <select
                    aria-label="Branch"
                    required
                    value={b.branchId}
                    onChange={(e) => {
                      change({
                        allocation: r.allocation.map((x, j) =>
                          j === n ? { ...x, branchId: e.target.value } : x,
                        ),
                      });
                    }}
                  >
                    <option value="">Choose branch</option>
                    {data.branches.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                  <label>
                    Share %
                    <DecimalInput
                      required
                      style={{ width: 100 }}
                      value={b.percent}
                      onChange={(e) => {
                        change({
                          allocation: r.allocation.map((x, j) =>
                            j === n ? { ...x, percent: e.target.value } : x,
                          ),
                        });
                      }}
                    />
                  </label>
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => {
                      change({ allocation: r.allocation.filter((_, j) => j !== n) });
                    }}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              {r.allocation.length < data.branches.length && (
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => {
                    change({
                      allocation: [
                        ...r.allocation,
                        { branchId: '', percent: r.allocation.length ? '' : '100' },
                      ],
                    });
                  }}
                >
                  Add branch
                </Button>
              )}
            </div>
            <small>
              For branch analysis. Shares must total 100%. Vouchers post to the company ledger.
            </small>
          </details>
          <details>
            <summary>Contract, budget, tax and notes</summary>
            <fieldset>
              {field('reference', 'Contract reference')}
              {money('budget', 'Monthly budget')}
              {money('deposit', 'Security deposit')}
              <label>
                Contract expiry
                <DateInput
                  type="date"
                  value={r.expiry ?? ''}
                  onChange={(e) => {
                    change({ expiry: e.target.value || null });
                  }}
                />
              </label>
              {integer('noticeDays', 'Review days before expiry', 0, 365)}
              <label className="expense-inline">
                <input
                  type="checkbox"
                  checked={r.renew}
                  onChange={(e) => {
                    change({ renew: e.target.checked });
                  }}
                />
                Contract auto-renews
              </label>
              {field('notes', 'Notes')}
              {field('costCentre', 'Cost centre')}
              {field('taxTag', currency === 'BDT' ? 'VAT / tax reference' : 'SST / tax reference')}
              <label>
                Tax deductibility
                <select
                  value={r.treatment ?? 'unreviewed'}
                  onChange={(e) => {
                    change({ treatment: e.target.value as NonNullable<ExpenseRule['treatment']> });
                  }}
                >
                  <option value="unreviewed">Finance review</option>
                  <option value="deductible">Deductible</option>
                  <option value="non-deductible">Non-deductible</option>
                  <option value="partial">Partially deductible</option>
                </select>
              </label>
              <label className="expense-inline">
                <input
                  type="checkbox"
                  checked={!!r.evidence}
                  onChange={(e) => {
                    change({ evidence: e.target.checked });
                  }}
                />
                Require bill reference or attachment before posting
              </label>
            </fieldset>
          </details>
          {error && <p role="alert">{error}</p>}
          {dupe && (
            <p role="alert">
              A similar schedule already starts on this date. Check its branch allocation before
              saving.
            </p>
          )}
          <div className="expense-actions exp-footer">
            <Button disabled={busy} type="submit">
              <Save size={15} />
              {editing ? 'Update future schedule' : preset ? 'Save template' : 'Save expense'}
            </Button>
            {!editing && !preset && (
              <>
                {r.kind !== 'variable' && !r.evidence && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      submit('pay');
                    }}
                  >
                    Save & pay now
                    <ArrowRight size={14} />
                  </Button>
                )}
                <Button
                  disabled={busy}
                  variant="ghost"
                  onClick={() => {
                    submit('preset');
                  }}
                >
                  Save as template
                </Button>
              </>
            )}
          </div>
        </div>
      </Panel>
      <aside className="exp-side">
        <section>
          <h3>
            <Wallet size={16} /> {instalment ? 'Instalment plan' : 'Payment preview'}{' '}
            <small>{currency}</small>
          </h3>
          <div className="exp-total">
            <span>
              {single
                ? 'One-time amount'
                : instalment
                  ? 'Remaining commitment'
                  : 'First billing month'}
            </span>
            <strong>
              {exact(
                cash
                  .times(instalment ? Math.max(0, (r.count ?? 0) - r.paidBefore) : schedule.monthly)
                  .toFixed(),
              )}
            </strong>
          </div>
          {!single && (
            <div className="expense-heading">
              <span>Next 12 months</span>
              <b>{exact(cash.times(schedule.annual).toFixed())}</b>
            </div>
          )}
          {instalment && valid.success && (
            <>
              <div className="expense-heading">
                <span>Contract incl. down payment</span>
                <b>
                  {exact(
                    cash
                      .times(r.count ?? 0)
                      .plus(r.downPayment)
                      .toFixed(),
                  )}
                </b>
              </div>
              <progress value={r.paidBefore} max={r.count ?? 1} />
              <small>
                {r.paidBefore} of {r.count} already paid
              </small>
            </>
          )}
          <h3>
            <CalendarDays size={16} /> Upcoming payments
          </h3>
          {schedule.dates.map((d, n) => (
            <div className="expense-heading" key={d}>
              <span>
                {new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', {
                  day: '2-digit',
                  month: 'short',
                  year: 'numeric',
                  timeZone: 'UTC',
                })}{' '}
                {n === 0 && <small>· Next</small>}
              </span>
              <b>{exact(cash.toFixed())}</b>
            </div>
          ))}
          <small>
            {preset
              ? 'Templates create no bills or calendar entries.'
              : r.kind === 'variable'
                ? 'Estimates only. Confirm actual amounts before payment.'
                : 'Calendar reminders only. Review the voucher before posting.'}
          </small>
        </section>
        {selected && (
          <section>
            <h3>
              <Landmark size={16} />
              Posting accounts
            </h3>
            <span>
              Debit · {selected.code} · {selected.name}
            </span>
            <span>
              Pay from · {funding.find((a) => a.id === r.fundingId)?.name ?? 'Choose in voucher'}
            </span>
          </section>
        )}
      </aside>
    </form>
  );
}
