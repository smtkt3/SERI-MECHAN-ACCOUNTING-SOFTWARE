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
import { payrollAmount as money, payrollMonth, PayrollStatus } from './payroll-layout';
import { Figures, sumMoney } from './payroll-advances';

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
  const [month, setMonth] = useState(data.companyDay.slice(0, 7));
  const [wholeYear, setWholeYear] = useState(true);
  const [person, setPerson] = useState('');
  const [selected, setSelected] = useState('');
  const year = useCompanyQuery<PayrollWorkspace>(path, { tab: 'reports', period: month }, !!month);
  const paid = (year.data?.runs ?? []).filter(
    (r) => r.state === 'posted' && (wholeYear || r.period === month),
  );
  const slips = view === 'payslips',
    commission = view === 'commission',
    payments = view === 'payments';
  const runId = paid.find((r) => r.id === selected)?.id ?? paid[0]?.id ?? '';
  const detail = useCompanyQuery<PayrollRun>(
    path + '/runs/' + runId,
    {},
    !!runId && (slips || commission || payments),
  );
  const run = detail.data;
  const rows =
    run?.slips?.filter((r) =>
      (r.name + ' ' + r.code).toLowerCase().includes(person.toLowerCase()),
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
          <input
            aria-label="Reporting month"
            type="month"
            value={month}
            onChange={(e) => {
              setMonth(e.target.value);
              setSelected('');
            }}
          />
          <label className="pay-check">
            <input
              type="checkbox"
              checked={wholeYear}
              onChange={(e) => {
                setWholeYear(e.target.checked);
              }}
            />
            Full year {month.slice(0, 4)}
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
            {year.isFetching ? 'Loading payroll…' : 'No posted payroll in this period.'}
          </p>
        ) : null}
      </Panel>
      {detail.error && <Failure error={detail.error} />}
      {view === 'reports' && !!paid.length && (
        <>
          <Figures
            currency={data.currency}
            values={{
              'Gross pay': sumMoney(paid.map((r) => r.totals.gross)),
              'Staff deductions': sumMoney(paid.map((r) => r.totals.employeeContributions)),
              'Advances recovered': sumMoney(paid.map((r) => r.totals.advances)),
              'Net salary': sumMoney(paid.map((r) => r.totals.net)),
            }}
          />
          <Panel title={'Payroll summary · ' + data.currency}>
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
                      <td>{paidItem?.date ?? '—'}</td>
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
              {run.canRelease && !run.settled ? 'Record payment' : 'View settlement details'}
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
        <Panel title="Commission by employee">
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
