'use client';
import { useState } from 'react';
import { Button } from '@erp/ui/button';
import {
  allowsSection,
  type PayrollRun,
  type PayrollWorkspace,
  type PayrollSlip,
} from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { Failure, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import {
  payrollAmount as money,
  payrollMonth,
  PayrollStatus,
  PaymentSummary,
} from './payroll-layout';
import { Figures } from './payroll-advances';
import { EmailAction } from '@/features/mail/mail-centre';
import { accountingDay } from '@/shared/format';
import { payrollCheck, paymentStage, periodRows, sumMoney } from './payroll-summary';

const path = 'business/payroll';
export function RunReports({
  base,
  view,
  data,
  renderSlip,
}: {
  base: string;
  view: string;
  data: PayrollWorkspace;
  renderSlip: (run: PayrollRun, s: PayrollSlip) => React.ReactNode;
}) {
  const { caps } = useCompany();
  const [month, setMonth] = useState(
    data.runs?.find((item) => item.state === 'posted')?.period ?? data.companyDay.slice(0, 7),
  );
  const [wholeYear, setWholeYear] = useState(false);
  const [branch, setBranch] = useState('');
  const [person, setPerson] = useState('');
  const [selected, setSelected] = useState('');
  const year = useCompanyQuery<PayrollWorkspace>(path, { tab: 'reports', period: month }, !!month);
  const posted = (year.data?.runs ?? []).filter((item) => item.state === 'posted');
  const branches = Array.from(
    new Set(posted.flatMap((row) => (row.branch ? [row.branch] : []))),
  ).sort();
  const paid = periodRows(posted, month, branch, wholeYear && view === 'reports');
  const check = payrollCheck(paid);
  const slips = view === 'payslips',
    commission = view === 'commission',
    payments = view === 'payments';
  const runId = paid.find((r) => r.id === selected)?.id ?? paid[0]?.id ?? '';
  const detail = useCompanyQuery<PayrollRun>(
    path + '/runs/' + runId,
    {},
    !!runId && (slips || commission || payments),
  );
  const run =
    runId && detail.data?.id === runId && detail.data.state === 'posted' ? detail.data : undefined;
  const rows =
    run?.slips?.filter((r) =>
      (r.name + ' ' + r.code).toLowerCase().includes(person.trim().toLowerCase()),
    ) ?? [];
  const canPrint = allowsSection(caps.sectionAccess, '/payroll', 'print');
  const label = slips
    ? 'Payslips'
    : commission
      ? 'Ticket commission'
      : payments
        ? 'Settlement register'
        : 'Posted payroll';
  const all = paid.flatMap((r) => r.people ?? []);
  const staffTotals = new Map<
    string,
    { name: string; gross: string[]; net: string[]; commission: string[]; advances: string[] }
  >();
  for (const p of all) {
    const emp = staffTotals.get(p.code) ?? {
      name: p.name,
      gross: [],
      net: [],
      advances: [],
      commission: [],
    };
    for (const field of ['gross', 'net', 'commission', 'advances'] as const)
      emp[field].push(p[field]);
    staffTotals.set(p.code, emp);
  }
  return (
    <>
      <Panel
        title={label}
        aside={
          canPrint && paid.length > 0 && !slips && !commission && !payments ? (
            <Button
              variant="outline"
              onClick={() => {
                window.print();
              }}
            >
              Print report
            </Button>
          ) : undefined
        }
      >
        <div className="pay-filters">
          {view === 'reports' && (
            <label>
              Period
              <select
                aria-label="Report period"
                value={wholeYear ? 'year' : 'month'}
                onChange={(event) => {
                  setWholeYear(event.target.value === 'year');
                  setSelected('');
                }}
              >
                <option value="month">Monthly</option>
                <option value="year">Annual</option>
              </select>
            </label>
          )}
          {view === 'reports' && (data.canPrepare || data.canReview) && (
            <WorkspaceLink className="text-link" href={base + '/payroll/commission'}>
              Commission details
            </WorkspaceLink>
          )}
          {wholeYear ? (
            <label>
              Year
              <input
                type="number"
                min="2000"
                max="9999"
                defaultValue={month.slice(0, 4)}
                onChange={(e) => {
                  setMonth(/^[2-9][0-9]{3}$/.test(e.target.value) ? e.target.value + '-01' : '');
                  setBranch('');
                  setSelected('');
                }}
              />
            </label>
          ) : (
            <label>
              Month
              <input
                aria-label="Reporting month"
                type="month"
                value={month}
                onChange={(e) => {
                  setMonth(e.target.value);
                  setSelected('');
                  setBranch('');
                }}
              />
            </label>
          )}
          <label>
            Branch
            <select
              aria-label="Reporting branch"
              value={branch}
              onChange={(e) => {
                setBranch(e.target.value);
                setSelected('');
              }}
            >
              <option value="">All accessible branches</option>
              {branches.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </select>
          </label>
          {(slips || commission || payments) && !!paid.length && (
            <select
              aria-label="Payroll run"
              value={runId}
              onChange={(e) => {
                setSelected(e.target.value);
              }}
            >
              {paid.map((r) => (
                <option key={r.id} value={r.id}>
                  {payrollMonth(r.period)} · {r.branch ?? 'Company'}
                </option>
              ))}
            </select>
          )}
          {(slips || commission) && runId && (
            <input
              aria-label="Find employee"
              placeholder="Employee name or code"
              value={person}
              onChange={(e) => {
                setPerson(e.target.value);
              }}
            />
          )}
          {runId && (slips || payments || commission) && (
            <WorkspaceLink className="text-link" href={base + '/payroll/' + runId}>
              {payments ? 'Open payments' : 'Open payroll run'}
            </WorkspaceLink>
          )}
        </div>
        {year.error ? (
          <Failure error={year.error} />
        ) : !paid.length ? (
          <p className="panel-body">
            {!month
              ? 'Choose a reporting period.'
              : year.isFetching
                ? 'Loading payroll…'
                : 'No posted payroll in this period.'}
          </p>
        ) : null}
      </Panel>
      {detail.error && <Failure error={detail.error} />}
      {detail.isLoading && <p role="status">Loading payroll details…</p>}
      {view === 'reports' && !!paid.length && (
        <>
          <Figures
            currency={data.currency}
            values={{
              'Gross pay': sumMoney(paid.map((r) => r.totals.gross)),
              'Staff deductions': sumMoney(paid.map((r) => r.totals.employeeContributions)),
              'Advances recovered': sumMoney(paid.map((r) => r.totals.advances)),
              'Net salary': sumMoney(paid.map((r) => r.totals.net)),
              'Employer contributions': sumMoney(paid.map((r) => r.totals.employerContributions)),
            }}
          />
          <p className="pay-caption" role="status">
            {check.matches
              ? 'Pay check passed · Gross less staff deductions and advances equals net salary.'
              : 'Review required · One or more payroll totals do not balance.'}{' '}
            Reports use the earnings month. Ledger entries use the accounting date.
          </p>
          <Panel
            title={
              'Payroll summary · ' +
              (wholeYear ? month.slice(0, 4) : payrollMonth(month)) +
              ' · ' +
              (branch || 'All accessible branches') +
              ' · ' +
              data.currency
            }
          >
            <div className="table-scroll">
              <table className="data-table payroll-table">
                <thead>
                  <tr>
                    {[
                      'Month',
                      'Branch',
                      'Staff',
                      'Gross',
                      'Commission',
                      'Employee deductions',
                      'Employer contributions',
                      'Advances',
                      'Net',
                      'Status',
                    ].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {paid.map((r) => (
                    <tr key={r.id}>
                      <th>
                        <WorkspaceLink className="text-link" href={base + '/payroll/' + r.id}>
                          {payrollMonth(r.period)}
                        </WorkspaceLink>
                      </th>
                      <td>{r.branch ?? 'Company'}</td>
                      <td>{r.employees}</td>
                      {(
                        [
                          'gross',
                          'commission',
                          'employeeContributions',
                          'employerContributions',
                          'advances',
                          'net',
                        ] as const
                      ).map((k) => (
                        <td key={k}>{money(r.totals[k])}</td>
                      ))}
                      <td>
                        <PayrollStatus run={r} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          {staffTotals.size > 0 && (
            <Panel title="By employee">
              <div className="table-scroll">
                <table className="data-table payroll-table">
                  <thead>
                    <tr>
                      {['Employee', 'Gross', 'Commission', 'Advances', 'Net salary'].map((k) => (
                        <th key={k}>{k}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from(staffTotals, ([code, v]) => (
                      <tr key={code}>
                        <th>
                          {v.name}
                          <small>{code}</small>
                        </th>
                        {[v.gross, v.commission, v.advances, v.net].map((amount, i) => (
                          <td key={i}>{money(sumMoney(amount))}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </>
      )}
      {payments && run && (
        <Panel title={payrollMonth(run.period)} aside={<PayrollStatus run={run} />}>
          <p className="pay-caption">
            {paymentStage(run)} · Accounting date {accountingDay(run.date)}
          </p>
          <PaymentSummary run={run} currency={data.currency} />
          <div className="table-scroll">
            <table className="data-table payroll-table">
              <thead>
                <tr>
                  <th>Payable</th>
                  <th>Amount</th>
                  <th>Paid on</th>
                  <th>Reference</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {run.dues?.map((d) => {
                  const paidItem = run.payments?.find((p) => p.code === d.code);
                  return (
                    <tr key={d.code}>
                      <th>{d.code}</th>
                      <td>{money(d.amount)}</td>
                      <td>{paidItem ? accountingDay(paidItem.date) : '—'}</td>
                      <td>{paidItem?.reference ?? '—'}</td>
                      <td>{paidItem ? 'Paid' : 'Outstanding'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="panel-body actions">
            <WorkspaceLink className="button-link" href={base + '/payroll/' + run.id}>
              {run.canRelease &&
              allowsSection(caps.sectionAccess, '/payroll', 'post') &&
              !run.settled
                ? 'Record payment'
                : 'View settlement details'}
            </WorkspaceLink>
            {allowsSection(caps.sectionAccess, '/calendar', 'create') && (
              <WorkspaceLink className="text-link" href={base + '/calendar?payrollReminder=1'}>
                Set a payroll reminder
              </WorkspaceLink>
            )}
          </div>
        </Panel>
      )}
      {commission && run && (
        <Panel
          title="Commission by employee"
          aside={
            <strong>
              {data.currency} {money(sumMoney(rows.map((row) => row.commission)))}
            </strong>
          }
        >
          <p className="pay-caption">
            Open the transactions to see posted ticket margins and refund adjustments. Negative
            margins do not reduce basic pay.
          </p>
          <div className="table-scroll">
            <table className="data-table payroll-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Posted ticket and refund evidence</th>
                  <th>Commission base</th>
                  <th>Commission</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th>
                      {r.name}
                      <small>{r.code}</small>
                    </th>
                    <td>
                      {r.commissionSources.length ? (
                        <details>
                          <summary>{r.commissionSources.length} transactions</summary>
                          {r.commissionSources.map((s) => (
                            <p key={s.id}>
                              {s.kind} · {s.number ?? '—'} · {money(s.amount)}
                            </p>
                          ))}
                        </details>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{money(r.commissionBase)}</td>
                    <td>{money(r.commission)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {slips && run && (
        <>
          <div className="actions">
            {canPrint && !!rows.length && (
              <Button
                onClick={() => {
                  window.print();
                }}
              >
                Print {rows.length} payslip{rows.length === 1 ? '' : 's'} / Save PDF
              </Button>
            )}
          </div>
          <div className="pay-print">
            {rows.map((s) => (
              <section className="panel" key={s.id}>
                {renderSlip(run, s)}
                {!run.walkthrough && (
                  <div className="pay-email" data-payroll-private>
                    <EmailAction
                      kind="payslip"
                      document={run.id}
                      employee={s.id}
                      label="Email payslip"
                    />
                  </div>
                )}
                {canPrint && (
                  <Button
                    variant="outline"
                    onClick={(e) => {
                      const node = e.currentTarget.closest('section.panel');
                      node?.setAttribute('data-only', '');
                      window.addEventListener(
                        'afterprint',
                        () => node?.removeAttribute('data-only'),
                        { once: true },
                      );
                      window.print();
                    }}
                  >
                    Print this payslip
                  </Button>
                )}
              </section>
            ))}
          </div>
        </>
      )}
      {(commission || slips) && run && !rows.length && <p>No matching employees.</p>}
    </>
  );
}
