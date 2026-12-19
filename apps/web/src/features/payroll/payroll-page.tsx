'use client';

import { useState, type ReactNode, type SubmitEvent } from 'react';
import brand from '../reports/seri-mechan-travel.jpg';
import Image from 'next/image';
import { usePayrollMutation, type Preview } from './payroll-actions';
import { Advances, Attendance, Figures } from './payroll-advances';
import { SamplePayroll } from './sample-payroll';
import { RunReports } from './payroll-reports';
import { Banknote, Printer, Users } from 'lucide-react';
import {
  payrollCountrySchemes,
  allowsSection,
  payrollEmployeeSchema,
  payrollPolicyApprovalSchema,
  payrollPolicySchema,
  payrollReviewSchema,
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
      <Image
        src={brand}
        alt="Seri Mechan Travel"
        className="pay-brand"
        unoptimized
        width={170}
        height={30}
      />
      <header className="payroll-slip-header">
        <div>
          <h3>
            {run.walkthrough ? 'Sample ' : ''}
            {run.state === 'posted' ? 'Payslip' : 'Payroll preview'}
          </h3>
          <p>
            {company} · {payrollMonth(run.period)}
          </p>
        </div>
        <div>
          <strong>{slip.name}</strong>
          <p>
            {slip.code} · {slip.payableDays}/{slip.periodDays} payable days
          </p>
        </div>
      </header>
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
                {source.kind === 'refund' ? 'Ticket refund' : 'Ticket sale'} ·{' '}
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

export function PayrollPage({
  base,
  id,
  synthetic = false,
}: {
  base: string;
  id?: string;
  synthetic?: boolean;
}) {
  const { company, caps, scope } = useCompany();
  const [sample, setSample] = useState(false);
  const canPrepare = caps.permissions.includes('payroll.run.prepare');
  const showExample =
    synthetic &&
    canPrepare &&
    !scope.viewBranch &&
    !caps.sectionAccess?.branchIds &&
    allowsSection(caps.sectionAccess, '/payroll') &&
    allowsSection(caps.sectionAccess, '/settings#payroll') &&
    (!id || ['reports', 'employees', 'settings', 'advances', 'payslips', 'payments'].includes(id));
  if (showExample && sample)
    return (
      <SamplePayroll
        initial={id}
        close={() => {
          setSample(false);
        }}
      />
    );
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
        actions={
          showExample && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSample(true);
              }}
            >
              View sample payroll
            </Button>
          )
        }
      />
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
              <PolicyForm key={data.policy?.version ?? 0} data={data} reload={reload} />
            )
          }
        </WorkspaceData>
      ) : id === 'new' ? (
        <WorkspaceData tab="batch">{(data) => <NewRun base={base} data={data} />}</WorkspaceData>
      ) : id ? (
        <RunDetail id={id} />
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
              {data.summary && (
                <Figures
                  currency={data.currency}
                  values={{
                    'Salary payable': data.summary.salary,
                    'Statutory dues': data.summary.statutory,
                    'Advances outstanding': data.summary.advances,
                  }}
                />
              )}
              <PayrollOverview data={data} base={base} />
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
  const [search, setSearch] = useState('');
  const { caps } = useCompany();
  const [editing, setEditing] = useState<Employee>();
  const mutation = usePayrollMutation(reload);
  const change = (values: Partial<Employee>) => {
    setEditing((previous) => previous && { ...previous, ...values });
  };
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
              placeholder="Employee name or code"
              aria-label="Find employee"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
            />
          </div>
        )}
        {data.employees?.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Employee</th>
                  <th>Branch</th>
                  <th>Statutory group</th>
                  <th>Effective from</th>
                  <th>Basic salary</th>
                  <th>Ticket commission</th>
                  {data.canPrepare && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {data.employees
                  .filter((e) =>
                    (e.name + ' ' + e.code).toLowerCase().includes(search.toLowerCase()),
                  )
                  .map(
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
                                {v.effectiveFrom} · {payrollAmount(v.basic)} +{' '}
                                {payrollAmount(v.allowance)}
                              </p>
                            ))}
                          </details>
                        </td>
                        <td>
                          {data.branches?.find((branch) => branch.id === employee.branchId)?.name ??
                            'Company-wide'}
                        </td>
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
                        {data.canPrepare && (
                          <td>
                            <Button
                              variant="outline"
                              onClick={() => {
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
              void mutation.save('/employees', payrollEmployeeSchema, editing, () => {
                setEditing(undefined);
              });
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
                  value={editing.effectiveFrom}
                  onChange={(e) => {
                    change({ effectiveFrom: e.target.value });
                  }}
                />
              </Field>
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
                  required
                  value={editing.allowance}
                  onChange={(e) => {
                    change({ allowance: e.target.value });
                  }}
                />
              </Field>
              <Field label="Ticketing staff">
                <select
                  value={editing.operatorId ?? ''}
                  onChange={(e) => {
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
              <Field label="Commission rate (0.10 = 10%)">
                <input
                  {...money}
                  disabled={!editing.operatorId}
                  value={editing.commissionRate}
                  onChange={(e) => {
                    change({ commissionRate: e.target.value });
                  }}
                />
              </Field>
            </div>
            {mutation.feedback}
            <div className="actions">
              <Button type="submit" disabled={mutation.saving}>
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
  const previousMonth = new Date(workspace.companyDay.slice(0, 7) + '-01T00:00:00Z');
  previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
  const [period, setPeriod] = useState(previousMonth.toISOString().slice(0, 7));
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
  if (!workspace.canPrepare) return <Notice title="Payroll preparation access required" />;
  return (
    <Panel title="Prepare monthly payroll">
      <form
        className="panel-body stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          if (!preview) {
            void mutation.save<Preview>(
              '/preview',
              payrollRunInputSchema,
              { period, accountingDate: date, adjustments: Object.values(adjustments) },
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
              adjustments: Object.values(adjustments),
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
        {!completed && <Notice title="Choose a completed payroll month" />}
        {completed && !data && !batch.error && <Notice title="Loading payroll month…" />}
        {data && !data.activePolicy && (
          <Notice title="Approve a payroll policy for this month">
            A separate reviewer approves the statutory groups and posting accounts.{' '}
            <WorkspaceLink className="text-link" href={base + '/payroll/settings'}>
              Open payroll settings
            </WorkspaceLink>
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
          <div className="table-scroll">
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
                  ].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {employees.map((e) => {
                  const s = preview?.slips.find((slip) => slip.id === e.id);
                  return (
                    <tr key={e.id}>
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
                          : (e.attendance?.overtime ?? adjustments[e.code]?.overtime ?? '0')}
                      </td>
                      <td>{s ? payrollAmount(s.bonus) : (adjustments[e.code]?.bonus ?? '0')}</td>
                      <td>{s ? payrollAmount(s.commission) : '—'}</td>
                      <td>{s ? payrollAmount(s.employeeContributions) : '—'}</td>
                      <td>{payrollAmount(s?.advances ?? e.scheduled ?? '0')}</td>
                      <td>
                        <strong>{s ? payrollAmount(s.net) : '—'}</strong>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {preview ? (
          <PayrollMetrics values={preview.totals} currency={workspace.currency} />
        ) : data?.activePolicy && !!employees.length ? (
          <small>
            Basic salary and allowance are shown before proration. Calculate a preview to see exact
            deductions and take-home pay.
          </small>
        ) : null}
        <fieldset className="pay-adjust" disabled={mutation.saving || !!created}>
          {data?.activePolicy &&
            employees.map((employee) => {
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
                  employee: '0',
                  employer: '0',
                  reference: '',
                };
                adjust(employee.code, {
                  certified: [
                    ...rows.filter((r) => r.code !== rule.code),
                    { ...current, [key]: value },
                  ],
                });
              };
              return (
                <details
                  key={employee.id}
                  className="panel"
                  open={certified.length > 0 || undefined}
                >
                  <summary className="panel-heading">
                    {employee.code} · {employee.name} · Adjustments{' '}
                    {certified.length > 0 ? 'and certified amounts' : ''}
                  </summary>
                  <div className="panel-body stack">
                    <div className="form-grid">
                      {employee.attendance ? (
                        <p>
                          Attendance recorded · {employee.attendance.paidLeave} paid leave ·{' '}
                          {employee.attendance.unpaidDays} unpaid days · Overtime{' '}
                          {payrollAmount(employee.attendance.overtime)}
                        </p>
                      ) : (
                        <Field label="Override payable days">
                          <input
                            type="number"
                            min="0"
                            max="31"
                            placeholder="Employment days"
                            value={a?.payableDays ?? ''}
                            onChange={(e) => {
                              adjust(employee.code, {
                                payableDays:
                                  e.target.value === '' ? undefined : e.target.valueAsNumber,
                              });
                            }}
                          />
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
                              {...money}
                              value={a?.[key] ?? '0'}
                              onChange={(e) => {
                                adjust(employee.code, { [key]: e.target.value });
                              }}
                            />
                          </Field>
                        ))}
                      <Field label="Adjustment evidence">
                        <input
                          value={a?.reference ?? ''}
                          onChange={(e) => {
                            adjust(employee.code, { reference: e.target.value || undefined });
                          }}
                        />
                      </Field>
                    </div>
                    {certified.map((rule) => {
                      const row = a?.certified?.find((r) => r.code === rule.code);
                      return (
                        <fieldset key={rule.code} className="form-grid">
                          <legend>{payrollSchemeLabels[rule.code].label} · Certified amount</legend>
                          <Field label="Employee deduction">
                            <input
                              {...money}
                              value={row?.employee ?? ''}
                              onChange={(e) => {
                                setCertified(rule, 'employee', e.target.value);
                              }}
                            />
                          </Field>
                          <Field label="Employer contribution">
                            <input
                              {...money}
                              value={row?.employer ?? ''}
                              onChange={(e) => {
                                setCertified(rule, 'employer', e.target.value);
                              }}
                            />
                          </Field>
                          <Field label="Calculation reference">
                            <input
                              value={row?.reference ?? ''}
                              onChange={(e) => {
                                setCertified(rule, 'reference', e.target.value);
                              }}
                            />
                          </Field>
                        </fieldset>
                      );
                    })}
                  </div>
                </details>
              );
            })}
        </fieldset>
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
              Recalculate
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

function RunDetail({ id }: { id: string }) {
  const { company } = useCompany();
  const data = useCompanyQuery<PayrollRun>(path + '/runs/' + id);
  const mutation = usePayrollMutation(data.refetch);
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState<PayrollSlip>();
  const [settlement, setSettlement] = useState<{
    code: string;
    date: string;
    amount: string;
    reference: string;
    backdateReason: string;
  }>();
  const run = data.data;
  if (data.error) return <Failure error={data.error} />;
  if (!run) return <Notice title="Loading payroll run…" />;
  const review = (decision: 'approve' | 'reject') =>
    mutation.save('/runs/' + id + '/review', payrollReviewSchema, {
      digest: run.digest,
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
          {run.reason && <p>{run.reason}</p>}
          {run.canReview && (
            <>
              <Field label="Approval backdate or rejection reason">
                <textarea
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
              </Field>
              <div className="actions">
                <Button onClick={() => void review('approve')} disabled={mutation.saving}>
                  Approve and post accrual
                </Button>
                <Button
                  variant="outline"
                  disabled={mutation.saving}
                  onClick={() => void review('reject')}
                >
                  Reject payroll
                </Button>
              </div>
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
        <Panel title="Payment and statutory settlements">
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
                          ) : run.canRelease ? (
                            <Button
                              variant="outline"
                              onClick={() => {
                                setSettlement({
                                  code: due.code,
                                  amount: due.amount,
                                  date: run.date,
                                  reference: '',
                                  backdateReason: '',
                                });
                              }}
                            >
                              Record bank settlement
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
            {settlement && (
              <form
                className="stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  void mutation.save(
                    '/runs/' + id + '/release',
                    payrollSettlementSchema,
                    {
                      ...settlement,
                      backdateReason: settlement.backdateReason.trim() || undefined,
                    },
                    () => {
                      setSettlement(undefined);
                    },
                  );
                }}
              >
                <div className="form-grid">
                  <Field label="Amount">
                    <input {...money} readOnly value={settlement.amount} />
                  </Field>
                  <Field label="Bank payment date">
                    <input
                      type="date"
                      required
                      value={settlement.date}
                      onChange={(e) => {
                        setSettlement({ ...settlement, date: e.target.value });
                      }}
                    />
                  </Field>
                  <Field label="Bank reference">
                    <input
                      required
                      value={settlement.reference}
                      onChange={(e) => {
                        setSettlement({ ...settlement, reference: e.target.value });
                      }}
                    />
                  </Field>
                  <Field label="Backdate reason">
                    <input
                      value={settlement.backdateReason}
                      onChange={(e) => {
                        setSettlement({ ...settlement, backdateReason: e.target.value });
                      }}
                    />
                  </Field>
                </div>
                <div className="actions">
                  <Button type="submit" disabled={mutation.saving}>
                    Post settlement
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
  const [profiles, setProfiles] = useState<PayrollPolicyInput['profiles']>(
    data.policy?.profiles ?? [],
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
      rules: profile.rules.map((rule) => {
        const edited = schedules[scheduleKeyFor(index, rule.code)];
        if (rule.method !== 'schedule' || edited === undefined) return rule;
        const bands = edited
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .map((line) => {
            const [upper, employee, employer, extra] = line.split(',').map((item) => item.trim());
            return {
              upTo: upper === '*' ? null : (upper ?? ''),
              employee: employee ?? '',
              employer: employer ?? '',
              ...(extra !== undefined ? { extra } : {}),
            };
          });
        return { ...rule, bands };
      }),
    }));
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
      <form onSubmit={savePolicy} className="panel-body stack">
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
              const methods =
                rule.code === 'PCB' || rule.code === 'TDS'
                  ? (['certified', 'excluded'] as const)
                  : ['EPF', 'SOCSO', 'EIS'].includes(rule.code)
                    ? (['schedule', 'certified', 'excluded'] as const)
                    : (['schedule', 'rate', 'certified', 'excluded'] as const);
              return (
                <details key={rule.code} className="panel">
                  <summary className="panel-heading">
                    {statutory.label} · {rule.method} ·{' '}
                    {rule.reference ? 'Configured' : 'Setup required'}
                  </summary>
                  <div className="panel-body stack">
                    <div className="form-grid">
                      <Field label="Calculation method">
                        <select
                          value={rule.method}
                          disabled={!data.canPrepare}
                          onChange={(e) => {
                            updateRule(index, rule.code, {
                              method: e.target.value as PayrollRule['method'],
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
                              <Field label="Employee rate (0.10 = 10%)">
                                <input
                                  {...money}
                                  required
                                  readOnly={!data.canPrepare}
                                  value={rule.employeeRate}
                                  onChange={(e) => {
                                    updateRule(index, rule.code, { employeeRate: e.target.value });
                                  }}
                                />
                              </Field>
                              <Field label="Employer rate (0.10 = 10%)">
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
              Save policy draft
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
