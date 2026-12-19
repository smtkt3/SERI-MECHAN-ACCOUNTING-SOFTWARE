'use client';
import { useState } from 'react';
import {
  allowsSection,
  payrollAdvanceSchema,
  payrollAdvanceReleaseSchema,
  payrollReviewSchema,
  payrollAttendanceSchema,
  type PayrollWorkspace,
  type PayrollAdvance,
} from '@erp/contracts';
import { addFinancialDecimals } from '@erp/financial-math';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay } from '@/shared/format';
import { Panel, Notice, Failure } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { payrollAmount as money, payrollMonth } from './payroll-layout';
import { usePayrollMutation } from './payroll-actions';

export function sumMoney(values: string[]) {
  return values.reduce((a, b) => addFinancialDecimals(a, b).toFixed(4), '0');
}
const positive = (s: string) => /[1-9]/.test(s);
const kinds = { issue: 'Advance', repay: 'Early repayment', reschedule: 'Change instalments' };
const states = {
  pending: 'Awaiting review',
  approved: 'Awaiting payment',
  posted: 'Posted',
  rejected: 'Rejected',
};
type Person = NonNullable<PayrollWorkspace['employees']>[number];
interface Props {
  data: PayrollWorkspace;
  reload: () => Promise<unknown>;
  base: string;
}
export function Figures({
  currency,
  values,
}: {
  currency: string;
  values: Record<string, string>;
}) {
  return (
    <div className="pay-figures">
      {Object.entries(values).map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <strong>
            <small>{currency}</small> {money(value)}
          </strong>
        </div>
      ))}
    </div>
  );
}
function AdvanceEditor({
  data,
  reload,
  close,
  initial,
}: {
  data: PayrollWorkspace;
  reload: Props['reload'];
  close: () => void;
  initial: { kind: PayrollAdvance['kind']; row?: PayrollAdvance };
}) {
  const { kind, row } = initial;
  const mutation = usePayrollMutation(reload);
  const [employee, setEmployee] = useState(row?.employeeId ?? '');
  const [method, setMethod] = useState('full');
  const [date, setDate] = useState(data.companyDay);
  const [first, setFirst] = useState(
    row?.nextMonth && row.nextMonth > data.companyDay.slice(0, 7)
      ? row.nextMonth
      : data.companyDay.slice(0, 7),
  );
  const who = data.employees?.find((e) => e.id === employee);
  const plan = kind !== 'repay';
  const move = kind !== 'reschedule';
  const branch = data.branches?.find((b) => b.id === who?.branchId)?.name;
  return (
    <Panel title={kind === 'issue' ? 'New salary advance' : kinds[kind]}>
      <form
        className="panel-body stack"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const input = {
            kind,
            employeeId: employee,
            ...(row ? { advanceId: row.id } : {}),
            note: f.get('note') === '' ? undefined : f.get('note'),
            ...(plan
              ? {
                  firstMonth: first,
                  instalments: method === 'full' ? 1 : parseInt(f.get('count') as string, 10),
                }
              : {}),
            ...(move
              ? {
                  date,
                  accountId: f.get('account'),
                  amount: f.get('amount'),
                  reference: f.get('reference'),
                }
              : {}),
          };
          void mutation.save('/advances', payrollAdvanceSchema, input, close);
        }}
      >
        <div className="pay-grid">
          <label>
            Employee
            <select
              required
              disabled={!!row}
              value={employee}
              onChange={(e) => {
                setEmployee(e.target.value);
              }}
            >
              <option value="">Choose employee</option>
              {data.employees?.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} · {e.code}
                </option>
              ))}
            </select>
          </label>
          <label>
            Branch
            <input readOnly value={who ? (branch ?? row?.branch ?? 'Company-wide') : '—'} />
          </label>
          {row && (
            <label>
              Outstanding · {data.currency}
              <input readOnly value={money(row.balance)} />
            </label>
          )}
          {move && (
            <>
              <label>
                {kind === 'issue' ? 'Advance date' : 'Repayment date'}
                <input
                  type="date"
                  required
                  value={date}
                  min={row?.date}
                  max={data.companyDay}
                  onChange={(e) => {
                    setDate(e.target.value);
                  }}
                />
              </label>
              <label>
                Amount · {data.currency}
                <input
                  name="amount"
                  required
                  inputMode="decimal"
                  placeholder="0.00"
                  pattern="[0-9]+([.][0-9]{1,2})?"
                />
              </label>
              <label>
                {kind === 'issue' ? 'Pay from' : 'Receive into'}
                <select name="account" required defaultValue="">
                  <option value="">Choose cash or bank</option>
                  {(['cash_in_hand', 'bank_account'] as const).map((type) => (
                    <optgroup key={type} label={type === 'cash_in_hand' ? 'Cash' : 'Bank'}>
                      {data.accounts
                        ?.filter((a) => a.subtype === type)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} · {a.name}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label>
                Payment reference
                <input
                  name="reference"
                  required
                  maxLength={150}
                  placeholder="Bank reference or cash voucher"
                />
              </label>
            </>
          )}
          {plan && (
            <>
              <label>
                Recovery method
                <select
                  value={method}
                  onChange={(e) => {
                    setMethod(e.target.value);
                  }}
                >
                  <option value="full">Full deduction</option>
                  <option value="split">Monthly instalments</option>
                </select>
              </label>
              {method === 'split' && (
                <label>
                  Number of instalments
                  <input name="count" type="number" min={2} max={120} required defaultValue={2} />
                </label>
              )}
              <label>
                First recovery month
                <input
                  type="month"
                  required
                  min={date.slice(0, 7)}
                  value={first}
                  onChange={(e) => {
                    setFirst(e.target.value);
                  }}
                />
              </label>
            </>
          )}
          <label>
            {move ? 'Note (optional)' : 'Reason for change'}
            <input name="note" maxLength={300} required={!move} />
          </label>
        </div>
        {who?.endDate && (
          <Notice title={'Employment ends ' + accountingDay(who.endDate)}>
            Review any balance that will remain after the final payroll.
          </Notice>
        )}
        {mutation.feedback}
        {mutation.verification}
        <div className="actions">
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.saving}>
            Submit for review
          </Button>
        </div>
      </form>
    </Panel>
  );
}
function AdvanceDecision({
  row,
  reload,
  today,
}: {
  row: PayrollAdvance;
  reload: Props['reload'];
  today: string;
}) {
  const mutation = usePayrollMutation(reload);
  const [reason, setReason] = useState('');
  const post = allowsSection(useCompany().caps.sectionAccess, '/payroll', 'post');
  if (!post || (!row.canReview && !row.canRelease)) return null;
  return (
    <div className="stack">
      <div className="actions">
        {row.canReview ? (
          <>
            <Button
              disabled={mutation.saving}
              onClick={() =>
                void mutation.save('/advances/' + row.id + '/review', payrollReviewSchema, {
                  decision: 'approve',
                  digest: row.digest,
                })
              }
            >
              Approve
            </Button>
            <input
              aria-label="Rejection reason"
              placeholder="Reason to reject"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
            <Button
              variant="outline"
              disabled={mutation.saving || reason.trim().length < 10}
              onClick={() =>
                void mutation.save('/advances/' + row.id + '/review', payrollReviewSchema, {
                  decision: 'reject',
                  reason,
                  digest: row.digest,
                })
              }
            >
              Reject
            </Button>
          </>
        ) : (
          <>
            {row.date < today && (
              <input
                aria-label="Backdate reason"
                placeholder="Backdate reason"
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            )}
            <Button
              disabled={mutation.saving}
              onClick={() =>
                void mutation.save(
                  '/advances/' + row.id + '/release',
                  payrollAdvanceReleaseSchema,
                  { digest: row.digest, backdateReason: reason || undefined },
                )
              }
            >
              {row.kind === 'repay' ? 'Confirm repayment' : 'Confirm payment'} &amp; post
            </Button>
          </>
        )}
      </div>
      {mutation.feedback}
      {mutation.verification}
    </div>
  );
}
export function Advances({ data, reload, base }: Props) {
  const [editor, setEditor] = useState<{ kind: PayrollAdvance['kind']; row?: PayrollAdvance }>();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [focus, setFocus] = useState('');
  const { caps } = useCompany();
  const prepare = data.canPrepare && allowsSection(caps.sectionAccess, '/payroll', 'create');
  const rows = (data.advanceRows ?? []).filter((r) =>
    [r.employee, r.reference, r.branch].join(' ').toLowerCase().includes(search.toLowerCase()),
  );
  const live = rows.filter((r) => r.kind === 'issue' && r.state === 'posted');
  const filtered = rows.filter(
    (r) =>
      !status ||
      r.state === status ||
      (status === 'open' && live.includes(r) && positive(r.balance)),
  );
  const selected = rows.find((r) => r.id === focus);
  const ready = data.advanceAccount && data.employees?.length && data.accounts?.length;
  return (
    <>
      <Figures
        currency={data.currency}
        values={{
          'Advances paid': sumMoney(live.map((r) => r.amount)),
          Recovered: sumMoney(live.map((r) => r.recovered)),
          Outstanding: sumMoney(live.map((r) => r.balance)),
          'Next instalments': sumMoney(live.map((r) => r.nextAmount)),
        }}
      />
      {prepare && !ready && (
        <Notice title="Finish advance setup">
          {!data.advanceAccount
            ? 'Select an employee advances asset account in the approved payroll policy. '
            : !data.employees?.length
              ? 'Add a payroll employee. '
              : 'Set up a posting cash or bank account. '}
          {allowsSection(caps.sectionAccess, '/settings#payroll') && (
            <WorkspaceLink className="text-link" href={base + '/payroll/settings'}>
              Payroll settings
            </WorkspaceLink>
          )}{' '}
          ·{' '}
          <WorkspaceLink className="text-link" href={base + '/payroll/employees'}>
            Employee info
          </WorkspaceLink>
        </Notice>
      )}
      {editor && (
        <AdvanceEditor
          initial={editor}
          data={data}
          reload={reload}
          close={() => {
            setEditor(undefined);
          }}
        />
      )}
      <Panel
        title="Advance register"
        aside={
          prepare && !editor ? (
            <Button
              disabled={!ready}
              onClick={() => {
                setEditor({ kind: 'issue' });
              }}
            >
              New advance
            </Button>
          ) : undefined
        }
      >
        <div className="pay-filters">
          <input
            aria-label="Find employee or reference"
            placeholder="Employee, branch or reference"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
          />
          <select
            aria-label="Filter advance status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
            }}
          >
            <option value="">All activity</option>
            <option value="open">Outstanding</option>
            {Object.entries(states).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className="table-scroll">
          <table className="data-table payroll-table">
            <thead>
              <tr>
                {[
                  'Employee',
                  'Date',
                  'Entry',
                  'Amount',
                  'Recovered',
                  'Outstanding',
                  'Next deduction',
                  'Status',
                  '',
                ].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => {
                const issued = live.includes(row);
                const due = issued && positive(row.balance);
                const ended = due && data.employees?.find((e) => e.id === row.employeeId)?.endDate;
                return (
                  <tr key={row.id}>
                    <th>
                      {row.employee}
                      <small>
                        {row.branch ?? 'Company-wide'}
                        {ended ? ' · Employment ends ' + accountingDay(ended) : ''}
                      </small>
                    </th>
                    <td>{accountingDay(row.date)}</td>
                    <td>
                      {kinds[row.kind]}
                      <small>{row.reference}</small>
                    </td>
                    <td>{money(row.amount)}</td>
                    <td>{issued ? money(row.recovered) : '—'}</td>
                    <td>{issued ? <strong>{money(row.balance)}</strong> : '—'}</td>
                    <td>
                      {due && row.nextMonth ? (
                        <>
                          {money(row.nextAmount)}
                          <small>{payrollMonth(row.nextMonth)}</small>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <span
                        className={
                          'payroll-status payroll-status--' + (due ? 'pending' : row.state)
                        }
                      >
                        {issued
                          ? due
                            ? positive(row.recovered)
                              ? 'Partial'
                              : 'Outstanding'
                            : 'Recovered'
                          : states[row.state]}
                      </span>
                    </td>
                    <td>
                      <Button
                        variant="outline"
                        onClick={() => {
                          setFocus(row.id === focus ? '' : row.id);
                        }}
                      >
                        {row.canReview ? 'Review' : row.canRelease ? 'Record payment' : 'Details'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!filtered.length && <p className="panel-body">No matching salary advances.</p>}
      </Panel>
      {selected && (
        <Panel title={selected.employee + ' · ' + kinds[selected.kind]}>
          <div className="panel-body stack">
            <div>
              {selected.account} · {selected.reference} · {data.currency} {money(selected.amount)}{' '}
              {selected.instalments
                ? ' · ' +
                  String(selected.instalments) +
                  ' deduction(s) from ' +
                  (selected.firstMonth ?? '')
                : ''}
            </div>
            {selected.note && <p>{selected.note}</p>}
            {selected.history.map((h) => (
              <WorkspaceLink
                className="text-link"
                href={base + '/payroll/' + h.runId}
                key={h.runId}
              >
                {payrollMonth(h.period)} · Payroll deduction {money(h.amount)}
              </WorkspaceLink>
            ))}
            {data.advanceRows
              ?.filter((r) => r.advanceId === selected.id)
              .map((r) => (
                <p key={r.id}>
                  {kinds[r.kind]} · {r.reference} · {states[r.state]} ·{' '}
                  {r.firstMonth ? String(r.instalments) + ' from ' + r.firstMonth : money(r.amount)}
                </p>
              ))}
            {prepare && live.includes(selected) && positive(selected.balance) && !editor && (
              <div className="actions">
                <Button
                  onClick={() => {
                    setEditor({ kind: 'repay', row: selected });
                  }}
                >
                  Record early repayment
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setEditor({ kind: 'reschedule', row: selected });
                  }}
                >
                  Postpone or adjust instalments
                </Button>
              </div>
            )}
            <AdvanceDecision
              key={selected.id}
              row={selected}
              reload={reload}
              today={data.companyDay}
            />
          </div>
        </Panel>
      )}
    </>
  );
}

function AttendanceEditor({
  employee: e,
  month,
  reload,
}: {
  employee: Person;
  month: string;
  reload: Props['reload'];
}) {
  const m = usePayrollMutation(reload);
  return (
    <form
      className="pay-att-row"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        void m.save('/attendance', payrollAttendanceSchema, {
          employeeId: e.id,
          period: month,
          expectedVersion: e.attendance?.version ?? 0,
          paidLeave: parseInt(f.get('paid') as string, 10),
          unpaidDays: parseInt(f.get('unpaid') as string, 10),
          overtime: f.get('ot'),
          reference: f.get('ref'),
        });
      }}
    >
      <div>
        <strong>{e.name}</strong>
        <small>
          {e.code} · {e.eligibleDays} eligible days
        </small>
      </div>
      <label>
        Paid leave
        <input
          required
          name="paid"
          type="number"
          min={0}
          max={e.eligibleDays}
          defaultValue={e.attendance?.paidLeave ?? 0}
        />
      </label>
      <label>
        Unpaid days
        <input
          required
          name="unpaid"
          type="number"
          min={0}
          max={e.eligibleDays}
          defaultValue={e.attendance?.unpaidDays ?? 0}
        />
      </label>
      <label>
        Overtime amount
        <input
          required
          name="ot"
          inputMode="decimal"
          defaultValue={e.attendance?.overtime ?? '0'}
        />
      </label>
      <label>
        Reference
        <input required name="ref" defaultValue={e.attendance?.reference} maxLength={240} />
      </label>
      <Button type="submit" disabled={m.saving}>
        {e.attendance ? 'Update' : 'Save'}
      </Button>
      {m.feedback}
      {m.verification}
    </form>
  );
}
export function Attendance({ data }: { data: PayrollWorkspace }) {
  const [month, setMonth] = useState(data.companyDay.slice(0, 7));
  const batch = useCompanyQuery<PayrollWorkspace>(
    'business/payroll',
    { tab: 'batch', period: month },
    !!month,
  );
  const can =
    data.canPrepare && allowsSection(useCompany().caps.sectionAccess, '/payroll', 'create');
  return (
    <Panel
      title="Monthly attendance"
      aside={
        <input
          aria-label="Payroll month"
          type="month"
          value={month}
          onChange={(e) => {
            setMonth(e.target.value);
          }}
        />
      }
    >
      <div className="panel-body stack">
        <p>
          Paid leave counts toward payable days. Unpaid days reduce basic salary and recurring
          allowance. Enter overtime in {data.currency}.
        </p>
        {batch.error ? (
          <Failure error={batch.error} />
        ) : !batch.data?.employees?.length ? (
          <p>{batch.isFetching ? 'Loading employees…' : 'No eligible employees for this month.'}</p>
        ) : (
          batch.data.employees.map((e) =>
            can ? (
              <AttendanceEditor
                key={month + e.id + String(e.attendance?.version ?? 0)}
                employee={e}
                month={month}
                reload={batch.refetch}
              />
            ) : (
              <p key={e.id}>
                {e.name} · {e.attendance?.paidLeave ?? 0} paid leave ·{' '}
                {e.attendance?.unpaidDays ?? 0} unpaid days · Overtime{' '}
                {money(e.attendance?.overtime ?? '0')}
              </p>
            ),
          )
        )}
      </div>
    </Panel>
  );
}
