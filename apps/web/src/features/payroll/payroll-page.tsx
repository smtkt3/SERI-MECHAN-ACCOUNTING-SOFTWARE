'use client';
import { TransactionBadge } from '@/shared/transaction-badge';
import { EmailAction } from '@/features/mail/mail-centre';

import { Fragment, useState, type ReactNode, type SubmitEvent } from 'react';
import { BrandLogo, usePrintBranding } from '@/shared/print-branding';
import { useLivePayroll, usePayrollMutation, type Preview } from './payroll-actions';
import { Advances, Attendance, Figures } from './payroll-advances';
import {
  paymentStage,
  revisionIssue,
  adjustmentError,
  normalRow,
  schemeSides,
  ruleProblem,
  prepareRule,
  commissionFraction,
  employmentStatus,
} from './payroll-summary';
import { PayrollTasks } from './payroll-tasks';
import { RunReports } from './payroll-reports';
import { Banknote, Printer, Users } from 'lucide-react';
import {
  payrollCountrySchemes,
  allowsSection,
  payrollEmployeeSchema,
  payrollPolicyApprovalSchema,
  payrollPolicySchema,
  payrollRunReviewSchema,
  payrollRunInputSchema,
  payrollSchemeLabels,
  payrollSettlementSchema,
  type PayrollEmployeeInput,
  type PayrollInputRow,
  type PayrollPolicyInput,
  type PayrollRule,
  type PayrollRun,
  type PayrollScheme,
  type PayrollSlip,
  type PayrollWorkspace,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { addFinancialDecimals, multiplyFinancialDecimals } from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel, Status } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import {
  payrollAmount,
  payrollMonth,
  PayrollAccrualBreakdown,
  PayrollMetrics,
  PayrollOverview,
  PaymentSummary,
  PayrollStages,
  PayrollStatus,
} from './payroll-layout';
import './payroll-layout.css';

const path = 'business/payroll';
const money = { inputMode: 'decimal' as const, placeholder: '0.00' };
function labelFor(code: PayrollScheme | 'SALARY') {
  if (code === 'SALARY') return 'Salaries';
  return Object.hasOwn(payrollSchemeLabels, code) ? payrollSchemeLabels[code].label : code;
}

const scheduleKeyFor = (profileIndex: number, code: PayrollScheme) => String(profileIndex) + code;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Payslip({
  slip,
  run,
  currency,
  company,
}: {
  slip: PayrollSlip;
  run: PayrollRun;
  currency: string;
  company: string;
}) {
  const { caps } = useCompany();
  const design = usePrintBranding(
    'report',
    null,
    caps.permissions.includes('platform.company.read'),
  );
  const earnings: [string, string][] = [
    ['Basic salary', slip.basic],
    ['Allowance', slip.allowance],
    ['Overtime', slip.overtime],
    ['Bonus', slip.bonus],
    ['Ticket commission', slip.commission],
  ];
  const deductions: [string, string][] = slip.rules.map((rule) => [
    labelFor(rule.code),
    rule.employee,
  ]);
  const deducted = addFinancialDecimals(slip.employeeContributions, slip.advances).toFixed(4);
  const groups = [
    { title: 'Earnings', totalLabel: 'Gross pay', rows: earnings, total: slip.gross },
    {
      title: 'Employee deductions',
      totalLabel: 'Total deductions',
      rows: [...deductions, ['Advance recovery', slip.advances] as const],
      total: deducted,
    },
  ];
  return (
    <div className="panel-body stack payroll-slip" data-payroll-slip>
      <div className="pay-slip-brand">
        <BrandLogo profile={design.data} />
        <span>Private &amp; confidential</span>
      </div>
      <header className="payroll-slip-header">
        <div>
          <h3>
            {run.walkthrough ? 'Sample ' : ''}
            {run.state === 'posted' ? 'Payslip' : 'Payroll preview'}
          </h3>
          <p>
            {company} · {payrollMonth(run.period)} · {run.branch ?? 'Company'}
          </p>
        </div>
        <div>
          <strong>{slip.name}</strong>
          <p>
            {slip.code} · {slip.payableDays}/{slip.periodDays} payable days
          </p>
        </div>
      </header>
      <div className="pay-slip-info">
        <span>Pay currency · {currency}</span>
        <span>Accounting date · {accountingDay(run.date)}</span>
        <span>Paid leave · {slip.paidLeave ?? 0} days</span>
        <span>Unpaid days · {slip.unpaidDays ?? 0}</span>
        {run.state === 'posted' && (
          <span>
            {run.payments?.find((item) => item.code === 'SALARY')?.date
              ? 'Salary paid · ' +
                accountingDay(run.payments.find((item) => item.code === 'SALARY')?.date ?? run.date)
              : /[1-9]/.test(slip.net)
                ? 'Salary outstanding'
                : 'No salary due'}
          </span>
        )}
      </div>
      <div className="payroll-slip-breakdown">
        {groups.map(({ title, rows, totalLabel, total }) => (
          <section key={title}>
            <h4>{title}</h4>
            <dl>
              {rows.map(([label, amount]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{payrollAmount(amount)}</dd>
                </div>
              ))}
              <div className="payroll-slip-subtotal">
                <dt>{totalLabel}</dt>
                <dd>
                  {currency} {payrollAmount(total)}
                </dd>
              </div>
            </dl>
          </section>
        ))}
      </div>
      <div className="payroll-slip-net">
        <span>Net pay</span>
        <strong>
          {currency} {payrollAmount(slip.net)}
        </strong>
      </div>
      <p className="payroll-slip-employer">
        Employer contributions · {currency} {payrollAmount(slip.employerContributions)}
      </p>
      {slip.recoveries?.map((r) => (
        <p key={r.id}>
          Advance {r.reference} · Recovered {payrollAmount(r.amount)} · Remaining{' '}
          {payrollAmount(r.remaining)}
        </p>
      ))}
      <details data-payroll-private>
        <summary>Commission evidence · {slip.commissionSources.length} sources</summary>
        <dl className="payroll-evidence">
          <div>
            <dt>Margin after refunds</dt>
            <dd>
              {currency} {payrollAmount(slip.commissionBase)}
            </dd>
          </div>
          {slip.commissionSources.map((source) => (
            <div key={source.id}>
              <dt>
                <TransactionBadge kind={source.kind === 'refund' ? 'refund' : 'sale'} /> ·{' '}
                {source.number === null || source.number === '' ? source.id : source.number}
              </dt>
              <dd>
                {currency} {payrollAmount(source.amount)}
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

function WorkspaceData({
  tab,
  children,
}: {
  tab: 'overview' | 'employees' | 'settings' | 'batch' | 'advances';
  children: (data: PayrollWorkspace, reload: () => Promise<unknown>) => ReactNode;
}) {
  const data = useCompanyQuery<PayrollWorkspace>(path, { tab });
  if (data.error) return <Failure error={data.error} />;
  if (!data.data) return <Notice title="Loading payroll…" />;
  if (!data.data.country)
    return (
      <Notice title="Company edition required">
        Bind this company to its Malaysian or Bangladeshi edition to configure payroll.
      </Notice>
    );
  return <>{children(data.data, data.refetch)}</>;
}

export function PayrollPage({ base, id }: { base: string; id?: string }) {
  const { company, caps } = useCompany();
  const canPrepare = caps.permissions.includes('payroll.run.prepare');
  const home = base + '/payroll';
  const titles: Record<string, string> = {
    employees: 'Employee Info',
    settings: 'Payroll Settings',
    new: 'Process Payroll',
    attendance: 'Attendance & Leave',
    advances: 'Salary Advance',
    commission: 'Commission',
    payments: 'Salary Payment',
    payslips: 'Payslips',
    reports: 'Payroll Reports',
  };
  const title = id ? (titles[id] ?? 'Payroll Run') : 'Payroll Dashboard';
  const mayCreate = canPrepare && allowsSection(caps.sectionAccess, '/payroll', 'create');
  return (
    <section className="stack payroll-workspace">
      <PageHeading
        title={title}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        icon={<Users size={20} />}
      />
      {!id && <PayrollTasks base={base} />}
      {id === 'advances' ? (
        <WorkspaceData tab="advances">
          {(data, reload) => <Advances data={data} reload={reload} base={base} />}
        </WorkspaceData>
      ) : id === 'attendance' ? (
        <WorkspaceData tab="overview">{(data) => <Attendance data={data} />}</WorkspaceData>
      ) : id && ['payments', 'reports', 'payslips', 'commission'].includes(id) ? (
        <WorkspaceData tab="overview">
          {(data) => (
            <RunReports
              view={id}
              data={data}
              base={base}
              renderSlip={(run, slip) => (
                <Payslip
                  slip={slip}
                  run={run}
                  currency={company.baseCurrency}
                  company={company.legalName}
                />
              )}
            />
          )}
        </WorkspaceData>
      ) : id === 'employees' ? (
        <WorkspaceData tab="employees">
          {(data, reload) => <Employees data={data} reload={reload} />}
        </WorkspaceData>
      ) : id === 'settings' ? (
        <WorkspaceData tab="settings">
          {(data, reload) =>
            data.walkthrough ? (
              <SamplePolicy data={data} />
            ) : (
              <PolicyForm
                key={String(data.policy?.version) + '-' + (data.policy?.state ?? '')}
                data={data}
                reload={reload}
              />
            )
          }
        </WorkspaceData>
      ) : id === 'new' ? (
        <WorkspaceData tab="batch">{(data) => <NewRun base={base} data={data} />}</WorkspaceData>
      ) : id ? (
        <RunDetail id={id} base={base} />
      ) : (
        <WorkspaceData tab="overview">
          {(data) => (
            <>
              {data.setup && (
                <Panel
                  title="Payroll readiness"
                  aside={
                    mayCreate && data.setup.approved && data.setup.employees > 0 ? (
                      <WorkspaceLink href={home + '/new'} className="button-link">
                        Process payroll
                      </WorkspaceLink>
                    ) : undefined
                  }
                >
                  <div className="pay-ready">
                    <div>
                      <small>Payroll policy</small>
                      <strong>
                        {data.setup.approved
                          ? 'Approved'
                          : data.setup.draft
                            ? 'Awaiting approval'
                            : 'Set up required'}
                      </strong>
                    </div>
                    <div>
                      <small>Employees</small>
                      <strong>{data.setup.employees} registered</strong>
                    </div>
                    <div>
                      <small>Advance account</small>
                      <strong>{data.setup.advanceAccount ? 'Mapped' : 'Not mapped'}</strong>
                    </div>
                    {allowsSection(caps.sectionAccess, '/calendar', 'create') && (
                      <WorkspaceLink
                        className="text-link"
                        href={base + '/calendar?payrollReminder=1'}
                      >
                        Set payroll reminder
                      </WorkspaceLink>
                    )}
                  </div>
                </Panel>
              )}
              <PayrollOverview data={data} base={base} />
              {data.summary && (
                <Panel title="Current balances · All periods">
                  <Figures
                    currency={data.currency}
                    values={{
                      'Salary payable': data.summary.salary,
                      'Statutory dues': data.summary.statutory,
                      'Advances outstanding': data.summary.advances,
                    }}
                  />
                </Panel>
              )}
            </>
          )}
        </WorkspaceData>
      )}
    </section>
  );
}

function Employees({ data, reload }: { data: PayrollWorkspace; reload: () => Promise<unknown> }) {
  type Employee = Omit<PayrollEmployeeInput, 'operationId'>;
  const advances = useCompanyQuery<PayrollWorkspace>(
    path,
    { tab: 'advances' },
    !!data.employees?.length && !data.walkthrough,
  );
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const { caps } = useCompany();
  const [percent, setPercent] = useState('0');
  const [editing, setEditing] = useState<Employee>();
  const mutation = usePayrollMutation(reload);
  const change = (values: Partial<Employee>) => {
    setEditing((previous) => previous && { ...previous, ...values });
  };
  const revision = editing?.id
    ? revisionIssue(
        data.employees?.find((item) => item.id === editing.id)?.effectiveFrom,
        editing.effectiveFrom,
      )
    : '';
  const editable = data.canPrepare && allowsSection(caps.sectionAccess, '/payroll', 'edit');
  const matches = (data.employees ?? []).filter(
    (e) =>
      (!status || employmentStatus(e, data.companyDay) === status) &&
      [e.name, e.code, data.branches?.find((b) => b.id === e.branchId)?.name]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const profiles = Array.from(
    new Set([...(data.profiles ?? []).map((item) => item.name), editing?.profile].filter(Boolean)),
  );
  return (
    <div className="stack">
      <Panel
        title="Employee register"
        aside={
          data.canPrepare &&
          allowsSection(caps.sectionAccess, '/payroll', 'create') && (
            <Button
              disabled={!data.profiles?.length}
              onClick={() => {
                setPercent('0');
                setEditing({
                  expectedVersion: 0,
                  code: '',
                  name: '',
                  startDate: data.companyDay,
                  endDate: null,
                  effectiveFrom: data.companyDay,
                  branchId: data.branchId ?? null,
                  operatorId: null,
                  profile: data.profiles?.[0]?.name ?? '',
                  basic: '0',
                  allowance: '0',
                  commissionRate: '0',
                });
              }}
            >
              Add employee
            </Button>
          )
        }
      >
        {!data.profiles?.length && data.canPrepare && (
          <Notice title="Set up a statutory group first">
            Approve a payroll policy with the group that applies to these employees.
          </Notice>
        )}
        {!!data.employees?.length && (
          <div className="pay-filters">
            <input
              placeholder="Name, code or branch"
              aria-label="Find employee"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
            />
            <select
              aria-label="Employment status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
              }}
            >
              <option value="">All employees</option>
              {['Active', 'Upcoming', 'Ended'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <small>{matches.length} employees</small>
          </div>
        )}
        {data.employees?.length && !matches.length ? (
          <p className="panel-body">No matching employees.</p>
        ) : matches.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Employee</th>
                  <th>Branch</th>
                  <th>Status</th>
                  <th>Statutory group</th>
                  <th>Effective from</th>
                  <th>Basic salary</th>
                  <th>Ticket commission</th>
                  {editable && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {matches.map(
                  ({
                    version,
                    revisions,
                    scheduled: _scheduled,
                    eligibleDays: _days,
                    attendance: _attendance,
                    ...employee
                  }) => (
                    <tr key={employee.id}>
                      <th>{employee.code}</th>
                      <td>
                        <details>
                          <summary>{employee.name}</summary>
                          <small>
                            {employee.startDate} – {employee.endDate ?? 'Current'}
                          </small>
                          {advances.data?.advanceRows
                            ?.filter(
                              (a) =>
                                a.employeeId === employee.id &&
                                a.kind === 'issue' &&
                                a.state === 'posted',
                            )
                            .map((a) => (
                              <p key={a.id}>
                                {a.reference} · Paid {payrollAmount(a.amount)} · Recovered{' '}
                                {payrollAmount(a.recovered)} · Outstanding{' '}
                                {payrollAmount(a.balance)}
                                {a.nextMonth
                                  ? ' · Next ' + a.nextMonth + ' · ' + payrollAmount(a.nextAmount)
                                  : ''}
                              </p>
                            ))}
                          {revisions?.map((v) => (
                            <p key={v.version}>
                              {accountingDay(v.effectiveFrom)} · Basic {payrollAmount(v.basic)} ·
                              Allowance {payrollAmount(v.allowance)}
                            </p>
                          ))}
                        </details>
                      </td>
                      <td>
                        {data.branches?.find((branch) => branch.id === employee.branchId)?.name ??
                          'Company-wide'}
                      </td>
                      <td>{employmentStatus(employee, data.companyDay)}</td>
                      <td>{employee.profile}</td>
                      <td>{accountingDay(employee.effectiveFrom)}</td>
                      <td>
                        {data.currency} {payrollAmount(employee.basic)}
                      </td>
                      <td>
                        {employee.operatorId
                          ? multiplyFinancialDecimals(employee.commissionRate, '100').toFixed() +
                            '%'
                          : '—'}
                      </td>
                      {editable && (
                        <td>
                          <Button
                            variant="outline"
                            onClick={() => {
                              setPercent(
                                multiplyFinancialDecimals(employee.commissionRate, '100').toFixed(),
                              );
                              setEditing({ ...employee, expectedVersion: version });
                            }}
                          >
                            Edit
                          </Button>
                        </td>
                      )}
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="panel-body">No payroll employees yet.</div>
        )}
      </Panel>
      {mutation.verification}
      {editing && (
        <Panel title={editing.id ? 'Salary and employment revision' : 'New employee'}>
          <form
            className="panel-body stack"
            onSubmit={(event) => {
              event.preventDefault();
              const rate = editing.operatorId ? commissionFraction(percent) : '0';
              if (rate === null || revision) return;
              void mutation.save(
                '/employees',
                payrollEmployeeSchema,
                { ...editing, allowance: editing.allowance || '0', commissionRate: rate },
                () => {
                  setEditing(undefined);
                },
              );
            }}
          >
            <div className="form-grid">
              <Field label="Employee code">
                <input readOnly placeholder="Assigned on save" value={editing.code} />
              </Field>
              <Field label="Employee name">
                <input
                  required
                  value={editing.name}
                  onChange={(e) => {
                    change({ name: e.target.value });
                  }}
                />
              </Field>
              <Field label="Branch">
                <select
                  disabled={!!editing.id || !!data.branchId}
                  value={editing.branchId ?? ''}
                  onChange={(e) => {
                    change({ branchId: e.target.value || null });
                  }}
                >
                  <option value="">Company-wide</option>
                  {data.branches?.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Employment start">
                <input
                  type="date"
                  required
                  value={editing.startDate}
                  onChange={(e) => {
                    change({
                      startDate: e.target.value,
                      ...(editing.id ? {} : { effectiveFrom: e.target.value }),
                    });
                  }}
                />
              </Field>
              <Field label="Employment end">
                <input
                  type="date"
                  min={editing.startDate}
                  value={editing.endDate ?? ''}
                  onChange={(e) => {
                    change({ endDate: e.target.value || null });
                  }}
                />
              </Field>
              <Field label="Effective from">
                <input
                  type="date"
                  required
                  min={editing.startDate}
                  aria-invalid={!!revision}
                  max={editing.endDate ?? undefined}
                  value={editing.effectiveFrom}
                  onChange={(e) => {
                    change({ effectiveFrom: e.target.value });
                  }}
                />
              </Field>
              {revision && <small role="alert">{revision}</small>}
              <Field label="Statutory group">
                <select
                  required
                  value={editing.profile}
                  onChange={(e) => {
                    change({ profile: e.target.value });
                  }}
                >
                  <option value="">Choose statutory group</option>
                  {profiles.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={'Basic salary · ' + data.currency}>
                <input
                  {...money}
                  required
                  value={editing.basic}
                  onChange={(e) => {
                    change({ basic: e.target.value });
                  }}
                />
              </Field>
              <Field label={'Recurring allowance · ' + data.currency}>
                <input
                  {...money}
                  value={editing.allowance}
                  onChange={(e) => {
                    change({ allowance: e.target.value });
                  }}
                />
              </Field>
              <Field label="Monthly fixed pay">
                <output>
                  {[editing.basic, editing.allowance || '0'].every((v) =>
                    /^\d{1,14}(?:\.\d{1,4})?$/.test(v),
                  )
                    ? data.currency +
                      ' ' +
                      payrollAmount(
                        addFinancialDecimals(editing.basic, editing.allowance || '0').toFixed(),
                      )
                    : '—'}
                </output>
                <small>Basic plus allowance before proration and deductions</small>
              </Field>
              <Field label="Ticketing staff">
                <select
                  value={editing.operatorId ?? ''}
                  onChange={(e) => {
                    if (!e.target.value) setPercent('0');
                    change({
                      operatorId: e.target.value || null,
                      ...(e.target.value ? {} : { commissionRate: '0' }),
                    });
                  }}
                >
                  <option value="">No commission link</option>
                  {data.staff?.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Ticket commission (%)">
                <input
                  {...money}
                  disabled={!editing.operatorId}
                  value={percent}
                  required
                  aria-invalid={!!editing.operatorId && commissionFraction(percent) === null}
                  onChange={(e) => {
                    setPercent(e.target.value);
                  }}
                />
                {editing.operatorId && commissionFraction(percent) === null && (
                  <small role="alert">Enter 0 to 100, with up to four decimal places.</small>
                )}
              </Field>
            </div>
            {mutation.feedback}
            <div className="actions">
              <Button type="submit" disabled={mutation.saving || !!revision}>
                Save employee
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEditing(undefined);
                }}
              >
                Close
              </Button>
            </div>
          </form>
        </Panel>
      )}
    </div>
  );
}

function lastOfMonth(period: string) {
  if (!/^\d{4}-\d{2}$/.test(period)) return '';
  const firstDay = new Date(period + '-01T00:00:00Z');
  if (!Number.isFinite(firstDay.valueOf())) return '';
  firstDay.setUTCMonth(firstDay.getUTCMonth() + 1, 0);
  return firstDay.toISOString().slice(0, 10);
}

function NewRun({ base, data: workspace }: { base: string; data: PayrollWorkspace }) {
  const { caps } = useCompany();
  const [expanded, setExpanded] = useState('');
  const previousMonth = new Date(workspace.companyDay.slice(0, 7) + '-01T00:00:00Z');
  previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
  const [period, setPeriod] = useState(() => {
    const requested =
      typeof window === 'undefined'
        ? null
        : new URLSearchParams(window.location.search).get('period');
    return requested && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(requested)
      ? requested
      : previousMonth.toISOString().slice(0, 7);
  });
  const [adjustments, setAdjustments] = useState<Record<string, Partial<PayrollInputRow>>>({});
  const [created, setCreated] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [date, setDate] = useState(workspace.companyDay);
  const lastDay = lastOfMonth(period);
  const completed = !!lastDay && lastDay <= workspace.companyDay;
  const batch = useCompanyQuery<PayrollWorkspace>(
    path,
    { tab: 'batch', period },
    completed && workspace.canPrepare,
  );
  const mutation = usePayrollMutation(batch.refetch);
  const data = completed ? batch.data : undefined;
  const employees = data?.employees ?? [];
  const ready = !!data?.activePolicy && employees.length > 0 && !created;
  const adjust = (code: string, update: Partial<PayrollInputRow>) => {
    setPreview(undefined);
    setAdjustments((rows) => ({
      ...rows,
      [code]: { ...rows[code], code, ...update },
    }));
  };
  const issues = employees
    .map((e) => ({
      id: e.id,
      problem: adjustmentError(
        e.code,
        e.eligibleDays,
        data?.profiles
          ?.find((item) => item.name === e.profile)
          ?.rules.filter((rule) => rule.method === 'certified') ?? [],
        adjustments[e.code],
      ),
    }))
    .filter((item) => item.problem);
  const normalized = Object.values(adjustments).map(normalRow);
  const canPrepare =
    workspace.canPrepare && allowsSection(caps.sectionAccess, '/payroll', 'create');
  const live = useLivePayroll(
    ready &&
      canPrepare &&
      !issues.length &&
      date >= lastDay &&
      date <= workspace.companyDay &&
      !preview &&
      !mutation.saving &&
      normalized.length
      ? JSON.stringify({ period, accountingDate: date, adjustments: normalized })
      : '',
  );
  const calculated = preview ?? live?.value;
  if (!workspace.canPrepare || !allowsSection(caps.sectionAccess, '/payroll', 'create'))
    return <Notice title="Payroll preparation access required" />;
  return (
    <Panel title="Prepare monthly payroll">
      <form
        className="panel-body stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          const first = issues[0];
          if (first) {
            setExpanded(first.id);
            requestAnimationFrame(() =>
              document
                .getElementById('pay-' + first.id + '-' + (first.problem?.field ?? ''))
                ?.focus(),
            );
            return;
          }
          if (!preview) {
            void mutation.save<Preview>(
              '/preview',
              payrollRunInputSchema,
              {
                period,
                accountingDate: date,
                adjustments: Object.values(adjustments).map(normalRow),
              },
              setPreview,
            );
            return;
          }
          void mutation.save(
            '/runs',
            payrollRunInputSchema,
            {
              period,
              accountingDate: date,
              previewDigest: preview.digest,
              adjustments: Object.values(adjustments).map(normalRow),
            },
            (result) => {
              setCreated(result.id ?? '');
            },
          );
        }}
      >
        <div className="form-grid">
          <Field label="Month">
            <input
              type="month"
              required
              disabled={mutation.saving}
              value={period}
              onChange={(e) => {
                setPreview(undefined);
                setExpanded('');
                setPeriod(e.target.value);
                setAdjustments({});
                setCreated('');
              }}
            />
          </Field>
          <Field label="Accounting date">
            <input
              type="date"
              required
              min={lastDay}
              max={workspace.companyDay}
              disabled={mutation.saving}
              value={date}
              onChange={(e) => {
                setPreview(undefined);
                setDate(e.target.value);
              }}
            />
          </Field>
        </div>
        {batch.error && <Failure error={batch.error} />}
        {completed && date.slice(0, 7) !== period && (
          <small>
            Pay relates to {payrollMonth(period)}. Ledger reports use the accounting date{' '}
            {date ? accountingDay(date) : '—'}. Advance deductions follow the payroll month.
          </small>
        )}
        {!completed && <Notice title="Choose a completed payroll month" />}
        {completed && !data && !batch.error && <Notice title="Loading payroll month…" />}
        {data && !data.activePolicy && (
          <Notice title="Approve a payroll policy for this month">
            A separate reviewer approves the statutory groups and posting accounts.{' '}
            {allowsSection(caps.sectionAccess, '/settings#payroll') && (
              <WorkspaceLink className="text-link" href={base + '/payroll/settings'}>
                Open payroll settings
              </WorkspaceLink>
            )}
          </Notice>
        )}
        {data?.activePolicy && !employees.length && (
          <Notice title="No eligible employees for this month">
            <WorkspaceLink className="text-link" href={base + '/payroll/employees'}>
              Open employees
            </WorkspaceLink>
          </Notice>
        )}
        {data?.activePolicy && !!employees.length && (
          <div className="table-scroll pay-run-grid">
            <table className="data-table payroll-table">
              <thead>
                <tr>
                  {[
                    'Employee',
                    'Days',
                    'Basic',
                    'Allowance',
                    'Overtime',
                    'Bonus',
                    'Commission',
                    'Staff deductions',
                    'Advance',
                    'Net pay',
                    'Adjustments',
                  ].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {employees.map((e) => {
                  const employee = e;
                  const problem = issues.find((item) => item.id === e.id)?.problem;
                  const attrs = (field: string) => ({
                    id: 'pay-' + e.id + '-' + field,
                    'aria-invalid': problem?.field === field,
                    'aria-describedby': problem?.field === field ? 'pay-error-' + e.id : undefined,
                  });
                  const hint = (field: string) =>
                    problem?.field === field && (
                      <small id={'pay-error-' + e.id} role="alert">
                        {problem.message}
                      </small>
                    );
                  const a = adjustments[employee.code];
                  const certified =
                    data.profiles
                      ?.find((item) => item.name === employee.profile)
                      ?.rules.filter((r) => r.method === 'certified') ?? [];
                  const setCertified = (
                    rule: PayrollRule,
                    key: 'employee' | 'employer' | 'reference',
                    value: string,
                  ) => {
                    const rows = a?.certified ?? [];
                    const current = rows.find((r) => r.code === rule.code) ?? {
                      code: rule.code,
                      employee: schemeSides(rule.code).employee ? '' : '0',
                      employer: schemeSides(rule.code).employer ? '' : '0',
                      reference: '',
                    };
                    adjust(employee.code, {
                      certified: [
                        ...rows.filter((r) => r.code !== rule.code),
                        { ...current, [key]: value },
                      ],
                    });
                  };
                  const s = calculated?.slips.find((slip) => slip.id === e.id);
                  return (
                    <Fragment key={e.id}>
                      <tr>
                        <th>
                          {e.name}
                          <small>{e.code}</small>
                        </th>
                        <td>
                          {s?.payableDays ??
                            adjustments[e.code]?.payableDays ??
                            (e.eligibleDays ?? 0) - (e.attendance?.unpaidDays ?? 0)}
                        </td>
                        <td>{payrollAmount(s?.basic ?? e.basic)}</td>
                        <td>{payrollAmount(s?.allowance ?? e.allowance)}</td>
                        <td>
                          {s
                            ? payrollAmount(s.overtime)
                            : (e.attendance?.overtime ??
                              normalRow(adjustments[e.code] ?? {}).overtime)}
                        </td>
                        <td>
                          {s ? payrollAmount(s.bonus) : normalRow(adjustments[e.code] ?? {}).bonus}
                        </td>
                        <td>{s ? payrollAmount(s.commission) : '—'}</td>
                        <td>{s ? payrollAmount(s.employeeContributions) : '—'}</td>
                        <td>
                          {payrollAmount(s?.advances ?? e.scheduled ?? '0')}
                          {s?.recoveries?.map((r) => (
                            <small key={r.id}>
                              {r.reference} · Remaining {payrollAmount(r.remaining)}
                            </small>
                          ))}
                        </td>
                        <td>
                          <strong>{s ? payrollAmount(s.net) : '—'}</strong>
                        </td>
                        <td>
                          <Button
                            variant="outline"
                            type="button"
                            id={'adjust-' + e.id}
                            aria-expanded={expanded === e.id}
                            aria-label={'Adjust payroll for ' + e.name}
                            onClick={() => {
                              setExpanded(expanded === e.id ? '' : e.id);
                            }}
                          >
                            {expanded === e.id
                              ? 'Close'
                              : problem
                                ? 'Required'
                                : a
                                  ? 'Adjusted'
                                  : 'Adjust'}
                          </Button>
                        </td>
                      </tr>
                      {expanded === e.id && (
                        <tr className="pay-edit-row">
                          <td colSpan={11}>
                            <fieldset
                              className="pay-adjust"
                              disabled={mutation.saving || !!created}
                            >
                              <legend>
                                {e.name} · {workspace.currency}
                              </legend>

                              <div className="panel-body stack">
                                <div className="form-grid">
                                  {employee.attendance ? (
                                    <p>
                                      Attendance recorded · {employee.attendance.paidLeave} paid
                                      leave · {employee.attendance.unpaidDays} unpaid days ·
                                      Overtime {payrollAmount(employee.attendance.overtime)}
                                    </p>
                                  ) : (
                                    <Field label="Override payable days">
                                      <input
                                        {...attrs('payableDays')}
                                        type="number"
                                        min="0"
                                        max={employee.eligibleDays ?? 31}
                                        placeholder="Employment days"
                                        value={a?.payableDays ?? ''}
                                        onChange={(e) => {
                                          adjust(employee.code, {
                                            payableDays:
                                              e.target.value === ''
                                                ? undefined
                                                : e.target.valueAsNumber,
                                          });
                                        }}
                                      />
                                      {hint('payableDays')}
                                    </Field>
                                  )}
                                  {(['overtime', 'bonus'] as const)
                                    .filter((k) => k !== 'overtime' || !employee.attendance)
                                    .map((key) => (
                                      <Field
                                        key={key}
                                        label={
                                          {
                                            overtime: 'Overtime',
                                            bonus: 'Bonus / festival allowance',
                                          }[key]
                                        }
                                      >
                                        <input
                                          {...attrs(key)}
                                          {...money}
                                          value={a?.[key] ?? ''}
                                          onChange={(e) => {
                                            adjust(employee.code, { [key]: e.target.value });
                                          }}
                                        />
                                        {hint(key)}
                                      </Field>
                                    ))}
                                  <Field label="Adjustment evidence">
                                    <input
                                      {...attrs('reference')}
                                      value={a?.reference ?? ''}
                                      onChange={(e) => {
                                        adjust(employee.code, {
                                          reference: e.target.value || undefined,
                                        });
                                      }}
                                    />
                                    {hint('reference')}
                                  </Field>
                                </div>
                                {certified.map((rule) => {
                                  const row = a?.certified?.find((r) => r.code === rule.code);
                                  return (
                                    <fieldset key={rule.code} className="form-grid">
                                      <legend>
                                        {payrollSchemeLabels[rule.code].label} · Certified amount
                                      </legend>
                                      {schemeSides(rule.code).employee && (
                                        <Field label="Employee deduction">
                                          <input
                                            {...attrs(rule.code + 'employee')}
                                            {...money}
                                            value={row?.employee ?? ''}
                                            onChange={(e) => {
                                              setCertified(rule, 'employee', e.target.value);
                                            }}
                                          />
                                          {hint(rule.code + 'employee')}
                                        </Field>
                                      )}
                                      {schemeSides(rule.code).employer && (
                                        <Field label="Employer contribution">
                                          <input
                                            {...attrs(rule.code + 'employer')}
                                            {...money}
                                            value={row?.employer ?? ''}
                                            onChange={(e) => {
                                              setCertified(rule, 'employer', e.target.value);
                                            }}
                                          />
                                          {hint(rule.code + 'employer')}
                                        </Field>
                                      )}
                                      <Field label="Calculation reference">
                                        <input
                                          {...attrs(rule.code + 'reference')}
                                          value={row?.reference ?? ''}
                                          onChange={(e) => {
                                            setCertified(rule, 'reference', e.target.value);
                                          }}
                                        />
                                        {hint(rule.code + 'reference')}
                                      </Field>
                                    </fieldset>
                                  );
                                })}
                              </div>
                            </fieldset>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {live?.error !== undefined && live.error !== null && <Failure error={live.error} />}
        {calculated ? (
          <div aria-live="polite">
            <strong>
              {created
                ? 'Submitted for review'
                : preview
                  ? 'Review before submission'
                  : 'Live estimate · Calculate preview to confirm'}
            </strong>
            <PayrollMetrics values={calculated.totals} currency={workspace.currency} />
          </div>
        ) : data?.activePolicy && !!employees.length ? (
          <small>
            Basic salary and allowance are shown before proration. Calculate a preview to see exact
            deductions and take-home pay.
          </small>
        ) : null}
        {issues.length > 0 && (
          <small role="status">
            {issues.length} employee {issues.length === 1 ? 'row needs' : 'rows need'} attention.
            Select Required to complete the details.
          </small>
        )}
        {mutation.feedback}
        <div className="actions">
          {preview && !created && (
            <Button
              variant="outline"
              type="button"
              disabled={mutation.saving}
              onClick={() => {
                setPreview(undefined);
              }}
            >
              Edit adjustments
            </Button>
          )}
          {created ? (
            <WorkspaceLink className="text-link" href={base + '/payroll/' + created}>
              Open submitted payroll
            </WorkspaceLink>
          ) : (
            <Button type="submit" disabled={mutation.saving || !ready}>
              {preview ? 'Submit for approval' : 'Calculate preview'}
            </Button>
          )}
        </div>
      </form>
      {mutation.verification}
    </Panel>
  );
}

function RunDetail({ id, base }: { id: string; base: string }) {
  const { company, caps } = useCompany();
  const overview = useCompanyQuery<PayrollWorkspace>(path, { tab: 'overview' });
  const today = overview.data?.companyDay;
  const post = allowsSection(caps.sectionAccess, '/payroll', 'post');
  const data = useCompanyQuery<PayrollRun>(path + '/runs/' + id);
  const mutation = usePayrollMutation(data.refetch);
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState<PayrollSlip>();
  const [settlement, setSettlement] = useState<{
    code: PayrollScheme | 'SALARY';
    date: string;
    amount: string;
    reference: string;
    backdateReason: string;
  }>();
  const [reviewerId, setReviewerId] = useState('');
  const run = data.data;
  if (data.error) return <Failure error={data.error} />;
  if (!run) return <Notice title="Loading payroll run…" />;
  const review = (decision: 'approve' | 'reject' | 'refer' | 'return' | 'confirm') =>
    mutation.save('/runs/' + id + '/review', payrollRunReviewSchema, {
      digest: run.digest,
      reviewerId: decision === 'refer' ? reviewerId : undefined,
      decision,
      reason: reason.trim() || undefined,
    });
  return (
    <div className="stack">
      {run.walkthrough && (
        <p className="payroll-walkthrough" role="note">
          Read-only walkthrough · Sample payroll in BDT
        </p>
      )}
      <Panel title={payrollMonth(run.period)} aside={<PayrollStatus run={run} />}>
        <div className="panel-body stack">
          <PayrollStages run={run} />
          <PayrollMetrics values={run.totals} currency={mutation.currency} />
          {run.journalId && (
            <p className="payroll-reference">
              Accrual journal <code>{run.journalReference ?? run.journalId}</code> ·{' '}
              {accountingDay(run.date)}
            </p>
          )}
          {run.referred && run.reviewNote && (
            <p>
              Additional review · {run.assignedName ?? 'Assigned reviewer'} · {run.reviewNote}
            </p>
          )}
          {run.returned &&
            caps.permissions.includes('payroll.run.prepare') &&
            allowsSection(caps.sectionAccess, '/payroll', 'create') && (
              <WorkspaceLink
                className="text-link"
                href={base + '/payroll/new?period=' + run.period}
              >
                Prepare corrected payroll for {payrollMonth(run.period)}
              </WorkspaceLink>
            )}
          {run.reason && <p>{run.reason}</p>}
          {run.canReview && post && (
            <>
              <Field label="Reason for backdating, referral, return or rejection (minimum 10 characters)">
                <textarea
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
              </Field>
              <div className="actions">
                <Button
                  onClick={() => void review(run.referred ? 'confirm' : 'approve')}
                  disabled={mutation.saving || !!reviewerId}
                >
                  {run.referred ? 'Confirm and post accrual' : 'Approve and post accrual'}
                </Button>
                <Button
                  variant="outline"
                  disabled={mutation.saving}
                  onClick={() => void review('return')}
                >
                  Return for correction
                </Button>
                <Button
                  variant="outline"
                  disabled={mutation.saving}
                  onClick={() => void review('reject')}
                >
                  Reject payroll
                </Button>
              </div>
              {!run.referred && (
                <details>
                  <summary>Additional approval (optional)</summary>
                  {run.reviewers?.length ? (
                    <div className="actions">
                      <Field label="Additional payroll reviewer">
                        <select
                          value={reviewerId}
                          onChange={(e) => {
                            setReviewerId(e.target.value);
                          }}
                        >
                          <option value="">Choose reviewer</option>
                          {run.reviewers.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Button
                        variant="outline"
                        disabled={!reviewerId || mutation.saving}
                        onClick={() => void review('refer')}
                      >
                        Request additional approval
                      </Button>
                      <small>
                        Posting waits for this reviewer. Only request this when another independent
                        check is needed.
                      </small>
                    </div>
                  ) : (
                    <p>No other eligible reviewer is available. One approval is sufficient.</p>
                  )}
                </details>
              )}
            </>
          )}
          {mutation.feedback}
        </div>
      </Panel>
      {mutation.verification}
      {!!run.slips?.length && (
        <Panel title="Employee payroll">
          <div className="table-scroll">
            <table className="data-table payroll-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th className="payroll-number">Gross pay</th>
                  <th className="payroll-number">Commission</th>
                  <th className="payroll-number">Staff deductions</th>
                  <th className="payroll-number">Advances</th>
                  <th className="payroll-number">Net pay</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {run.slips.map((slip) => (
                  <tr key={slip.id}>
                    <th scope="row">
                      {slip.name}
                      <small>{slip.code}</small>
                    </th>
                    <td className="payroll-number">{payrollAmount(slip.gross)}</td>
                    <td className="payroll-number">{payrollAmount(slip.commission)}</td>
                    <td className="payroll-number">{payrollAmount(slip.employeeContributions)}</td>
                    <td className="payroll-number">{payrollAmount(slip.advances)}</td>
                    <td className="payroll-number">
                      <strong>{payrollAmount(slip.net)}</strong>
                    </td>
                    <td>
                      <Button
                        variant="outline"
                        aria-label={'View payroll detail for ' + slip.name}
                        onClick={() => {
                          setSelected(slip);
                        }}
                      >
                        View payroll detail
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {selected && (
        <Panel
          title={selected.name}
          aside={
            <div className="actions">
              {run.state === 'posted' && (
                <EmailAction kind="payslip" document={run.id} employee={selected.id} />
              )}
              {run.state === 'posted' && allowsSection(caps.sectionAccess, '/payroll', 'print') && (
                <Button
                  variant="outline"
                  onClick={() => {
                    window.print();
                  }}
                >
                  <Printer size={15} /> Print payslip
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => {
                  setSelected(undefined);
                }}
              >
                Close
              </Button>
            </div>
          }
        >
          <Payslip
            slip={selected}
            run={run}
            currency={mutation.currency}
            company={company.legalName}
          />
        </Panel>
      )}
      {run.state === 'posted' && <PayrollAccrualBreakdown run={run} currency={mutation.currency} />}
      {run.state === 'posted' && (
        <Panel title="Salary and contribution payments">
          <div className="panel-body stack">
            <strong>{paymentStage(run)}</strong>
            {!run.settled && (
              <small>
                {run.canRelease && post
                  ? 'Record only completed bank movements. Each payment creates its ledger entry. No separate voucher is needed.'
                  : 'An independent treasury user records each completed bank payment here.'}
              </small>
            )}
          </div>
          <PaymentSummary run={run} currency={mutation.currency} />
          {overview.error && <Failure error={overview.error} />}
          <div className="panel-body stack">
            <div className="table-scroll">
              <table className="data-table payroll-table">
                <thead>
                  <tr>
                    <th scope="col">Payment</th>
                    <th scope="col" className="payroll-number">
                      Amount
                    </th>
                    <th scope="col">Status</th>
                    <th scope="col">Bank evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {run.dues?.map((due) => {
                    const payment = run.payments?.find((item) => item.code === due.code);
                    return (
                      <tr key={due.code}>
                        <th scope="row">{labelFor(due.code)}</th>
                        <td className="payroll-number">
                          {mutation.currency} {payrollAmount(due.amount)}
                        </td>
                        <td>
                          <Status value={payment ? 'settled' : 'pending'} />
                        </td>
                        <td>
                          {payment ? (
                            <>
                              {accountingDay(payment.date)} · {payment.reference}
                              {!run.walkthrough && (
                                <small className="payroll-reference">{payment.journalId}</small>
                              )}
                            </>
                          ) : run.canRelease && post && today ? (
                            <Button
                              variant="outline"
                              onClick={() => {
                                setSettlement({
                                  code: due.code,
                                  amount: due.amount,
                                  date: today,
                                  reference: '',
                                  backdateReason: '',
                                });
                              }}
                            >
                              Record payment
                            </Button>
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
            {settlement &&
              post &&
              today &&
              run.canRelease &&
              !run.payments?.some((item) => item.code === settlement.code) && (
                <form
                  className="stack"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void mutation.save(
                      '/runs/' + id + '/release',
                      payrollSettlementSchema,
                      {
                        ...settlement,
                        backdateReason:
                          settlement.date < today
                            ? settlement.backdateReason.trim() || undefined
                            : undefined,
                      },
                      () => {
                        setSettlement(undefined);
                      },
                    );
                  }}
                >
                  <div className="form-grid">
                    <Field label={labelFor(settlement.code) + ' · ' + mutation.currency}>
                      <input {...money} readOnly value={settlement.amount} />
                    </Field>
                    <Field label="Bank payment date">
                      <input
                        type="date"
                        required
                        min={run.date}
                        max={today}
                        value={settlement.date}
                        onChange={(e) => {
                          setSettlement({ ...settlement, date: e.target.value });
                        }}
                      />
                    </Field>
                    <Field label="Bank reference">
                      <input
                        required
                        maxLength={150}
                        pattern=".*\S.*"
                        value={settlement.reference}
                        onChange={(e) => {
                          setSettlement({ ...settlement, reference: e.target.value });
                        }}
                      />
                    </Field>
                    {settlement.date < today && (
                      <Field label="Backdate reason">
                        <input
                          required
                          minLength={10}
                          maxLength={500}
                          value={settlement.backdateReason}
                          onChange={(e) => {
                            setSettlement({ ...settlement, backdateReason: e.target.value });
                          }}
                        />
                      </Field>
                    )}
                  </div>
                  <div className="actions">
                    <Button type="submit" disabled={mutation.saving}>
                      Record completed payment
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setSettlement(undefined);
                      }}
                    >
                      Close
                    </Button>
                  </div>
                </form>
              )}
          </div>
        </Panel>
      )}
      <style>{`@media print { body:has([data-payroll-slip]) * { visibility:hidden; }
      body:has([data-payroll-slip]) [data-payroll-slip], body:has([data-payroll-slip]) [data-payroll-slip] * { visibility:visible; }
      [data-payroll-slip] { position:fixed; inset:0; padding:1rem; background:white; color:black; }
      [data-payroll-slip] [data-payroll-private] { display:none; } }`}</style>
    </div>
  );
}

const accountFields: [keyof PayrollPolicyInput['accounts'], string, string][] = [
  ['salaryExpense', 'Salary expense', 'expense'],
  ['commissionExpense', 'Commission expense', 'expense'],
  ['employerExpense', 'Employer contribution expense', 'expense'],
  ['salaryPayable', 'Salary payable', 'liability'],
  ['bank', 'Settlement bank', 'asset'],
  ['advances', 'Staff advance receivable', 'asset'],
];

function SamplePolicy({ data }: { data: PayrollWorkspace }) {
  const policy = data.policy;
  if (!policy) return null;
  const accountName = (id: string | null) => {
    const account = data.accounts?.find((item) => item.id === id);
    return account ? account.code + ' · ' + account.name : '—';
  };
  return (
    <div className="stack payroll-workspace">
      <p className="payroll-walkthrough" role="note">
        Read-only walkthrough · Illustrative statutory settings and ledger accounts
      </p>
      <Panel
        title="Statutory rules and accounts"
        aside={<span>Effective {accountingDay(policy.effectiveFrom)}</span>}
      >
        <div className="panel-body stack">
          <dl className="payroll-metadata">
            {accountFields.map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{accountName(policy.accounts[key])}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Panel>
      {policy.profiles.map((group) => (
        <Panel key={group.name} title={group.name}>
          <div className="table-scroll">
            <table className="data-table payroll-table">
              <thead>
                <tr>
                  <th scope="col">Statutory scheme</th>
                  <th scope="col">Calculation</th>
                  <th scope="col">Liability account</th>
                  <th scope="col">Evidence</th>
                </tr>
              </thead>
              <tbody>
                {group.rules.map((rule) => (
                  <tr key={rule.code}>
                    <th scope="row">{labelFor(rule.code)}</th>
                    <td>Certified amount per run</td>
                    <td>{accountName(rule.payableAccountId)}</td>
                    <td>{rule.reference}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}
    </div>
  );
}

function PolicyForm({ data, reload }: { data: PayrollWorkspace; reload: () => Promise<unknown> }) {
  const [effectiveFrom, setEffectiveFrom] = useState(
    data.policy?.effectiveFrom ?? data.companyDay.slice(0, 7) + '-01',
  );
  const [accounts, setAccounts] = useState<PayrollPolicyInput['accounts']>(
    data.policy?.accounts ?? {
      salaryExpense: '',
      commissionExpense: '',
      employerExpense: '',
      salaryPayable: '',
      bank: '',
      advances: null,
    },
  );
  const [profiles, setProfiles] = useState<PayrollPolicyInput['profiles']>(() =>
    (data.policy?.profiles ?? []).map((p) => ({
      ...p,
      rules: p.rules.map((r) => ({
        ...r,
        employeeRate: multiplyFinancialDecimals(r.employeeRate, '100').toFixed(),
        employerRate: multiplyFinancialDecimals(r.employerRate, '100').toFixed(),
      })),
    })),
  );
  const [schedules, setSchedules] = useState<Record<string, string>>({});
  const [reviewRef, setReviewRef] = useState('');
  const [issue, setIssue] = useState('');
  const mutation = usePayrollMutation(reload);
  const applicable = data.country ? payrollCountrySchemes[data.country] : [];
  const accountOptions = (classification: string, key?: string) =>
    (data.accounts ?? []).filter(
      (account) =>
        account.classification === classification &&
        (key === 'bank'
          ? account.subtype === 'bank_account'
          : account.subtype !== 'bank_account' && account.subtype !== 'cash_in_hand'),
    );
  const updateRule = (index: number, code: PayrollRule['code'], change: Partial<PayrollRule>) => {
    setProfiles((all) =>
      all.map((profile, n) =>
        n === index
          ? {
              ...profile,
              rules: profile.rules.map((rule) =>
                rule.code === code ? { ...rule, ...change } : rule,
              ),
            }
          : profile,
      ),
    );
  };
  const addProfile = () => {
    setIssue('');
    setProfiles((all) => [
      ...all,
      {
        name: '',
        rules: applicable.map((code) => ({
          code,
          method: 'certified',
          rounding: 'cent',
          payableAccountId: null,
          earnings: ['basic'],
          employeeRate: '0',
          employerRate: '0',
          cap: null,
          bands: [],
          reference: '',
        })),
      },
    ]);
  };
  function savePolicy(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssue('');
    const prepared = profiles.map((profile, index) => ({
      ...profile,
      rules: profile.rules.map((rule) =>
        prepareRule(rule, schedules[scheduleKeyFor(index, rule.code)]),
      ),
    }));
    for (const [index, profile] of prepared.entries()) {
      for (const rule of profile.rules) {
        if (ruleProblem(rule, accounts.salaryPayable)) {
          const detail = document.getElementById('rule-' + scheduleKeyFor(index, rule.code));
          detail?.setAttribute('open', '');
          detail?.querySelector('summary')?.focus();
          return;
        }
      }
    }
    if (profiles.length === 0) {
      setIssue('Add at least one statutory group.');
      return;
    }
    void mutation.save('/settings', payrollPolicySchema, {
      expectedVersion: data.policy?.version ?? 0,
      effectiveFrom,
      accounts,
      profiles: prepared,
    });
  }
  return (
    <Panel
      title="Statutory rules and accounts"
      icon={<Banknote size={16} />}
      aside={data.policy && <Status value={data.policy.state} />}
    >
      <form
        onSubmit={savePolicy}
        className="panel-body stack"
        onChange={() => {
          setIssue('');
        }}
      >
        <small>
          1 · Select where wages and contributions post. Confirm the settlement bank is the one used
          for salary payments. The advance account tracks amounts staff owe.
        </small>
        {data.policy?.state === 'draft' && (
          <Notice title="Awaiting independent review">
            An authorised payroll reviewer can approve this version in Payroll Settings. The last
            approved version stays in effect until then.
          </Notice>
        )}
        {data.policy?.state === 'approved' && data.canPrepare && (
          <small>
            Changes create a new policy version. Confirm the effective month before saving.
          </small>
        )}
        <div className="form-grid">
          <Field label="Effective from">
            <input
              type="date"
              required
              readOnly={!data.canPrepare}
              value={effectiveFrom}
              onChange={(e) => {
                setEffectiveFrom(e.target.value);
              }}
            />
          </Field>
          {accountFields.map(([key, label, classification]) => (
            <Field key={key} label={label}>
              <select
                required={key !== 'advances'}
                value={accounts[key] ?? ''}
                disabled={!data.canPrepare}
                onChange={(e) => {
                  setAccounts({
                    ...accounts,
                    [key]: e.target.value || (key === 'advances' ? null : ''),
                  });
                }}
              >
                <option value="">
                  {key === 'advances' ? 'No advance recovery account' : 'Select account'}
                </option>
                {accountOptions(classification, key).map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} · {account.name}
                  </option>
                ))}
              </select>
            </Field>
          ))}
        </div>
        {data.activePolicy && (
          <p>
            Approved policy v{data.activePolicy.version} · {data.activePolicy.effectiveFrom}
            {' · '}
            {data.activePolicy.professionalReference}
          </p>
        )}
        <small>
          2 · Assign one group per employee. Include only applicable schemes. Exclusions need a
          reason. Certified amounts are entered on each payroll run.
        </small>
        {!profiles.length && (
          <p>
            Create employee groups for the contribution and withholding rules that apply to your
            company.
          </p>
        )}
        {profiles.map((profile, index) => (
          <fieldset key={index} className="panel-body stack">
            <legend>{profile.name || 'Statutory group'}</legend>
            <Field label="Group name">
              <input
                required
                value={profile.name}
                readOnly={!data.canPrepare}
                onChange={(e) => {
                  setProfiles(
                    profiles.map((item, n) =>
                      n === index ? { ...item, name: e.target.value } : item,
                    ),
                  );
                }}
              />
            </Field>
            {profile.rules.map((rule) => {
              const statutory = payrollSchemeLabels[rule.code];
              const scheduleKey = scheduleKeyFor(index, rule.code);
              const problem = ruleProblem(
                prepareRule(rule, schedules[scheduleKey]),
                accounts.salaryPayable,
              );
              const methods =
                rule.code === 'PCB' || rule.code === 'TDS'
                  ? (['certified', 'excluded'] as const)
                  : ['EPF', 'SOCSO', 'EIS'].includes(rule.code)
                    ? (['schedule', 'certified', 'excluded'] as const)
                    : (['schedule', 'rate', 'certified', 'excluded'] as const);
              return (
                <details key={rule.code} id={'rule-' + scheduleKey} className="panel">
                  <summary className="panel-heading">
                    {statutory.label} · {rule.method} ·{' '}
                    {problem
                      ? 'Setup required'
                      : rule.method === 'excluded'
                        ? 'Excluded with reason'
                        : 'Configured'}
                  </summary>
                  <div className="panel-body stack">
                    <div className="form-grid">
                      {problem && <small role="alert">{problem}</small>}
                      <Field label="Calculation method">
                        <select
                          value={rule.method}
                          disabled={!data.canPrepare}
                          onChange={(e) => {
                            updateRule(index, rule.code, {
                              method: e.target.value as PayrollRule['method'],
                              reference: '',
                            });
                          }}
                        >
                          {methods.map((method) => (
                            <option key={method} value={method}>
                              {
                                {
                                  schedule: 'Contribution table',
                                  rate: 'Percentage',
                                  certified: 'Certified amount per run',
                                  excluded: 'Excluded with reason',
                                }[method]
                              }
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field
                        label={
                          rule.method === 'excluded'
                            ? 'Exclusion reason'
                            : 'Effective schedule or calculation reference'
                        }
                      >
                        <input
                          required
                          readOnly={!data.canPrepare}
                          value={rule.reference}
                          onChange={(e) => {
                            updateRule(index, rule.code, { reference: e.target.value });
                          }}
                        />
                      </Field>
                      {rule.method !== 'excluded' && (
                        <>
                          <Field label="Statutory payable account">
                            <select
                              required
                              value={rule.payableAccountId ?? ''}
                              disabled={!data.canPrepare}
                              onChange={(e) => {
                                updateRule(index, rule.code, {
                                  payableAccountId: e.target.value || null,
                                });
                              }}
                            >
                              <option value="">Select liability account</option>
                              {accountOptions('liability')
                                .filter((item) => item.id !== accounts.salaryPayable)
                                .map((item) => (
                                  <option key={item.id} value={item.id}>
                                    {item.code} · {item.name}
                                  </option>
                                ))}
                            </select>
                          </Field>
                          {rule.method !== 'certified' && (
                            <Field label="Contribution base cap">
                              <input
                                {...money}
                                readOnly={!data.canPrepare}
                                value={rule.cap ?? ''}
                                onChange={(e) => {
                                  updateRule(index, rule.code, { cap: e.target.value || null });
                                }}
                              />
                            </Field>
                          )}
                          {rule.method === 'rate' && (
                            <>
                              {schemeSides(rule.code).employee && (
                                <Field label="Employee rate (%)">
                                  <input
                                    {...money}
                                    required
                                    readOnly={!data.canPrepare}
                                    value={rule.employeeRate}
                                    onChange={(e) => {
                                      updateRule(index, rule.code, {
                                        employeeRate: e.target.value,
                                      });
                                    }}
                                  />
                                </Field>
                              )}
                              <Field label="Employer rate (%)">
                                <input
                                  {...money}
                                  required
                                  readOnly={!data.canPrepare}
                                  value={rule.employerRate}
                                  onChange={(e) => {
                                    updateRule(index, rule.code, { employerRate: e.target.value });
                                  }}
                                />
                              </Field>
                              <Field label="Rounding">
                                <select
                                  value={rule.rounding}
                                  disabled={!data.canPrepare}
                                  onChange={(e) => {
                                    updateRule(index, rule.code, {
                                      rounding: e.target.value as PayrollRule['rounding'],
                                    });
                                  }}
                                >
                                  <option value="cent">Nearest cent</option>
                                  <option value="whole_up">Round up to whole unit</option>
                                </select>
                              </Field>
                            </>
                          )}
                        </>
                      )}
                    </div>
                    {rule.method !== 'excluded' && (
                      <fieldset className="actions">
                        <legend>Include in contribution base</legend>
                        {(['basic', 'allowance', 'overtime', 'bonus', 'commission'] as const).map(
                          (key) => (
                            <label key={key}>
                              <input
                                type="checkbox"
                                checked={rule.earnings.includes(key)}
                                disabled={!data.canPrepare}
                                onChange={(e) => {
                                  updateRule(index, rule.code, {
                                    earnings: e.target.checked
                                      ? [...rule.earnings, key]
                                      : rule.earnings.filter((item) => item !== key),
                                  });
                                }}
                              />{' '}
                              {key}
                            </label>
                          ),
                        )}
                      </fieldset>
                    )}
                    {rule.method === 'schedule' && (
                      <Field label="Contribution bands (upper wage, employee amount, employer amount). Use * as the final upper wage.">
                        <textarea
                          rows={5}
                          required
                          readOnly={!data.canPrepare}
                          value={
                            schedules[scheduleKey] ??
                            rule.bands
                              .map((band) =>
                                [band.upTo ?? '*', band.employee, band.employer].join(', '),
                              )
                              .join('\n')
                          }
                          onChange={(e) => {
                            setSchedules({ ...schedules, [scheduleKey]: e.target.value });
                          }}
                        />
                      </Field>
                    )}
                    <a
                      className="text-link"
                      href={statutory.source}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Official {statutory.label} guidance
                    </a>
                  </div>
                </details>
              );
            })}
            {data.canPrepare && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setProfiles(profiles.filter((_, current) => current !== index));
                  setSchedules({});
                }}
              >
                Remove group
              </Button>
            )}
          </fieldset>
        ))}
        {issue && <p role="status">{issue}</p>}
        {data.canPrepare && (
          <div className="actions">
            <Button
              type="button"
              variant="outline"
              disabled={profiles.length >= 12}
              onClick={addProfile}
            >
              Add statutory group
            </Button>
            <Button type="submit" disabled={mutation.saving}>
              Save &amp; send for review
            </Button>
          </div>
        )}
      </form>
      {data.policy?.canReview && (
        <form
          className="panel-body stack"
          onSubmit={(event) => {
            event.preventDefault();
            void mutation.save('/settings/approve', payrollPolicyApprovalSchema, {
              expectedVersion: data.policy?.version,
              professionalReference: reviewRef,
            });
          }}
        >
          <Field label="Qualified review reference">
            <input
              required
              value={reviewRef}
              onChange={(e) => {
                setReviewRef(e.target.value);
              }}
            />
          </Field>
          <div className="actions">
            <Button type="submit" disabled={mutation.saving}>
              Approve policy
            </Button>
          </div>
        </form>
      )}
      <div className="panel-body">{mutation.feedback}</div>
      {mutation.verification}
    </Panel>
  );
}
