'use client';

import { useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { companyReadKey } from '@/entities/company-queries';
import { erp } from '@/shared/api';
import { Failure } from '@/shared/ui';
import { paymentTotals, monthlyTotals, periodRows } from './payroll-summary';
import {
  Banknote,
  Check,
  ClipboardCheck,
  FileText,
  ReceiptText,
  Users,
  Wallet,
} from 'lucide-react';
import {
  allowsSection,
  type PayrollRun,
  type PayrollTotals,
  type PayrollWorkspace,
} from '@erp/contracts';
import { addFinancialDecimals } from '@erp/financial-math';
import { accountingDay, exact } from '@/shared/format';
import { Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';

const monthLabel = new Intl.DateTimeFormat('en', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export function payrollMonth(value: string) {
  return monthLabel.format(new Date(value + '-01T00:00:00Z'));
}
export function payrollAmount(value: string) {
  const [integer = '', fraction = ''] = value.split('.');
  return exact(
    /[^0]/.test(fraction.slice(2)) ? value : integer + '.' + fraction.padEnd(2, '0').slice(0, 2),
  );
}

const metrics: [keyof PayrollTotals, string, typeof Banknote][] = [
  ['gross', 'Gross pay', Banknote],
  ['commission', 'Ticket commissions', ReceiptText],
  ['employeeContributions', 'Staff statutory deductions', ClipboardCheck],
  ['advances', 'Advance recovery', Wallet],
  ['net', 'Net pay', Wallet],
];

export function PayrollMetrics({ values, currency }: { values: PayrollTotals; currency: string }) {
  return (
    <dl className="payroll-metrics">
      {metrics.map(([key, label, Icon]) => (
        <div key={key}>
          <dt>
            <Icon aria-hidden="true" size={16} /> {label}
          </dt>
          <dd>
            <span>{currency}</span> {payrollAmount(values[key])}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const isSettled = (run: PayrollRun) =>
  run.state === 'posted' &&
  (run.settled ??
    (!!run.dues?.length &&
      run.dues.every((due) => run.payments?.some((payment) => payment.code === due.code))));

export function PayrollStatus({ run }: { run: PayrollRun }) {
  const text = run.returned
    ? 'Returned for correction'
    : run.state === 'pending' && run.referred
      ? 'Awaiting additional approval'
      : isSettled(run)
        ? 'Settled'
        : run.state === 'posted' && run.payments?.length
          ? 'Partly settled'
          : {
              pending: 'Awaiting approval',
              posted: 'Posted · Payments open',
              rejected: 'Rejected',
            }[run.state];
  return <span className={'payroll-status payroll-status--' + run.state}>{text}</span>;
}

export function PaymentSummary({ run, currency }: { run: PayrollRun; currency: string }) {
  if (run.state !== 'posted' || !run.dues || !run.payments) return null;
  return (
    <div className="pay-figures pay-payment-summary">
      {Object.entries(paymentTotals(run)).map(([label, value]) => (
        <div key={label}>
          <small>{label}</small>
          <strong>
            {currency} {payrollAmount(value)}
          </strong>
        </div>
      ))}
    </div>
  );
}
export function PayrollStages({ run }: { run: PayrollRun }) {
  const stages = [
    { name: 'Prepared', state: 'done', detail: 'Payroll amounts captured' },
    {
      name: 'Approval',
      state: run.state === 'posted' ? 'done' : 'current',
      detail: {
        pending: run.referred
          ? 'Waiting for the assigned reviewer'
          : 'One independent payroll approval required',
        posted: 'Accrual posted',
        rejected: run.returned ? 'Returned for correction' : 'Rejected',
      }[run.state],
    },
    {
      name: 'Settlement',
      state: isSettled(run) ? 'done' : run.state === 'posted' ? 'current' : 'later',
      detail: isSettled(run)
        ? 'Salary and statutory dues cleared'
        : run.state === 'posted'
          ? 'Record bank payment evidence'
          : 'Available after approval',
    },
  ];
  return (
    <ol className="payroll-stages" aria-label="Payroll progress">
      {stages.map(({ name, state, detail }, index) => (
        <li key={name} data-stage={state}>
          <span className="payroll-step" aria-hidden="true">
            {state === 'done' ? <Check size={15} /> : index + 1}
          </span>
          <span>
            <strong>{name}</strong>
            <small>{detail}</small>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function PayrollOverview({ data, base }: { data: PayrollWorkspace; base: string }) {
  const workspace = useCompany();
  const [month, setMonth] = useState(data.runs?.[0]?.period ?? data.companyDay.slice(0, 7));
  const [branch, setBranch] = useState('');
  const query = useCompanyQuery<PayrollWorkspace>(
    'business/payroll',
    { tab: 'reports', period: month },
    !!month && !data.walkthrough && !!data.runs?.length,
  );
  const available = data.walkthrough ? (data.runs ?? []) : (query.data?.runs ?? []);
  const branches = Array.from(
    new Set(available.flatMap((r) => (r.branch ? [r.branch] : []))),
  ).sort();
  const runs = periodRows(available, month, branch);
  const details = useQueries({
    queries: runs
      .filter((r) => r.state === 'posted' && !r.settled && !data.walkthrough)
      .map((run) => {
        const path = 'business/payroll/runs/' + run.id;
        return {
          queryKey: companyReadKey(workspace, path, {}, true, undefined, workspace.entitlement),
          queryFn: ({ signal }: { signal: AbortSignal }) =>
            erp<PayrollRun>(workspace.generation, path, workspace.scope, {}, { signal }),
          retry: false,
        };
      }),
  });
  const totals = monthlyTotals(
    runs.map((r) => details.find((d) => !d.error && d.data?.id === r.id)?.data ?? r),
  );
  const failed = details.find((q) => q.error);
  const cards: [string, string | null][] = [
    ['Employees', String(totals.employees)],
    ['Gross salary', totals.gross],
    ['Total deductions', totals.deductions],
    ['Net salary', totals.net],
    ['Salary paid', totals.paid],
    ['Salary outstanding', totals.open],
  ];
  return (
    <>
      {data.walkthrough && (
        <p className="payroll-walkthrough" role="note">
          Read-only walkthrough · Sample staff, rates and amounts in BDT
        </p>
      )}
      <Panel title="Monthly payroll" aside={<span>{data.currency}</span>}>
        <div className="pay-filters">
          <label>
            Payroll month
            <input
              aria-label="Payroll month"
              type="month"
              value={month}
              onChange={(e) => {
                setMonth(e.target.value);
                setBranch('');
              }}
            />
          </label>
          <label>
            Branch
            <select
              value={branch}
              onChange={(e) => {
                setBranch(e.target.value);
              }}
            >
              <option value="">All accessible branches</option>
              {branches.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
        </div>
        {query.error ? (
          <Failure error={query.error} />
        ) : !month ? (
          <p className="panel-body">Select a payroll month.</p>
        ) : query.isLoading ? (
          <p className="panel-body">Loading payroll…</p>
        ) : (
          <>
            {failed && <Failure error={failed.error} />}
            <div className="pay-summary">
              {cards.map(([label, value], i) => (
                <a key={label} href={runs.length ? '#payroll-register' : undefined}>
                  <span>{label}</span>
                  <strong>{value === null ? '—' : i === 0 ? value : payrollAmount(value)}</strong>
                </a>
              ))}
            </div>
            {!runs.length ? (
              <p className="pay-caption">No payroll runs for this selection.</p>
            ) : (
              <>
                <p className="pay-caption">
                  Posted runs only · Deductions include advance recoveries. Select a run for the
                  breakdown.
                </p>
                <div id="payroll-register">
                  <div className="table-scroll">
                    <table className="data-table payroll-table">
                      <thead>
                        <tr>
                          <th scope="col">Payroll month</th>
                          <th scope="col">Staff</th>
                          <th scope="col">Status</th>
                          <th scope="col" className="payroll-number">
                            Gross pay
                          </th>
                          <th scope="col" className="payroll-number">
                            Commission
                          </th>
                          <th scope="col" className="payroll-number">
                            Net pay
                          </th>
                          <th scope="col">Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runs.map((run) => (
                          <tr key={run.id}>
                            <th scope="row">
                              {payrollMonth(run.period)}
                              <small>
                                {run.branch ?? 'Company'} · {accountingDay(run.date)}
                              </small>
                            </th>
                            <td>{run.employees}</td>
                            <td>
                              <PayrollStatus run={run} />
                            </td>
                            <td className="payroll-number">
                              {data.currency} {payrollAmount(run.totals.gross)}
                            </td>
                            <td className="payroll-number">
                              {data.currency} {payrollAmount(run.totals.commission)}
                            </td>
                            <td className="payroll-number">
                              <strong>
                                {data.currency} {payrollAmount(run.totals.net)}
                              </strong>
                            </td>
                            <td>
                              <WorkspaceLink
                                className="text-link"
                                href={base + '/payroll/' + run.id}
                                aria-label={'View payroll for ' + payrollMonth(run.period)}
                              >
                                View run
                              </WorkspaceLink>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </Panel>
      {!data.runs?.length && (
        <Panel title="Set up payroll">
          <div className="panel-body stack">
            {data.canPrepare ? (
              <ol className="payroll-setup">
                <li>
                  <FileText size={18} aria-hidden="true" />
                  <span>
                    <strong>Set payroll rules and accounts</strong>
                    <small>
                      Choose the statutory groups, liability accounts and settlement bank. An
                      independent reviewer approves the policy.
                    </small>
                    {allowsSection(workspace.caps.sectionAccess, '/settings#payroll') && (
                      <WorkspaceLink href={base + '/payroll/settings'} className="text-link">
                        Open payroll settings
                      </WorkspaceLink>
                    )}
                  </span>
                </li>
                <li>
                  <Users size={18} aria-hidden="true" />
                  <span>
                    <strong>Add employees and link ticketing staff</strong>
                    <small>
                      Enter effective salary dates, branch, statutory group and the commission
                      agreed for each staff member.
                    </small>
                    <WorkspaceLink href={base + '/payroll/employees'} className="text-link">
                      Open employees
                    </WorkspaceLink>
                  </span>
                </li>
                <li>
                  <ClipboardCheck size={18} aria-hidden="true" />
                  <span>
                    <strong>Prepare a payroll run</strong>
                    <small>
                      Enter the month and any adjustments. Finance posts the accrual after review,
                      then treasury records the settlement.
                    </small>
                  </span>
                </li>
              </ol>
            ) : (
              <p>Submitted payroll runs will appear here for review or settlement.</p>
            )}
          </div>
        </Panel>
      )}
    </>
  );
}

export function PayrollAccrualBreakdown({ run, currency }: { run: PayrollRun; currency: string }) {
  const totals = run.totals;
  const statutory = addFinancialDecimals(
    totals.employeeContributions,
    totals.employerContributions,
  ).toFixed(4);
  const accrual = addFinancialDecimals(totals.gross, totals.employerContributions).toFixed(4);
  const rows: [string, string | null, string | null][] = [
    ['Gross pay, including commissions', totals.gross, null],
    ['Employer statutory expense', totals.employerContributions, null],
    ['Salaries payable', null, totals.net],
    ['Statutory liabilities', null, statutory],
    ['Staff advance recovery', null, totals.advances],
  ];
  return (
    <Panel
      title={run.walkthrough ? 'Sample accrual breakdown' : 'Accrual breakdown'}
      aside={<span>{currency}</span>}
    >
      <div className="table-scroll">
        <table className="data-table payroll-table">
          <thead>
            <tr>
              <th scope="col">Payroll entry</th>
              <th scope="col" className="payroll-number">
                Debit
              </th>
              <th scope="col" className="payroll-number">
                Credit
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, debit, credit]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td className="payroll-number">{debit === null ? '—' : payrollAmount(debit)}</td>
                <td className="payroll-number">{credit === null ? '—' : payrollAmount(credit)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td className="payroll-number">{payrollAmount(accrual)}</td>
              <td className="payroll-number">
                {payrollAmount(
                  addFinancialDecimals(
                    addFinancialDecimals(totals.net, statutory),
                    totals.advances,
                  ).toFixed(4),
                )}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Panel>
  );
}
