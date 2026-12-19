'use client';

import { useState } from 'react';
import { ArrowLeft, BadgeCheck, FlaskConical, Users } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { payrollSchemeLabels, type PayrollScheme } from '@erp/contracts';
import { subtractFinancialDecimals } from '@erp/financial-math';
import { PageHeading, Panel } from '@/shared/ui';
import { edition } from '@/shared/edition';
import { Figures, sumMoney } from './payroll-advances';
import { payrollAmount as money, payrollMonth } from './payroll-layout';
import samples from './sample-results.json';

const sections = [
  'Employees & payslips',
  'Advances',
  'Payments',
  'Reports',
  'Policy & accounts',
] as const;
type Section = (typeof sections)[number];
const scheme = (code: string) =>
  code === 'SALARY' ? 'Net salaries' : payrollSchemeLabels[code as PayrollScheme].label;
const accounts = [
  ['1110', 'Payroll bank'],
  ['1190', 'Staff advance receivable'],
  ['2198', 'Salaries payable'],
  ['2199', 'Statutory payable'],
  ['7101', 'Salary expense'],
  ['7102', 'Commission expense'],
  ['7103', 'Employer contribution expense'],
];
function Amounts({ items }: { items: Record<string, string> }) {
  return (
    <dl className="payroll-evidence">
      {Object.entries(items).map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{money(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

// An offline, read-only snapshot of the disposable payroll tests. No request
// or write path here can point sample employee codes at the working company.
export function SamplePayroll({ close, initial }: { close: () => void; initial?: string }) {
  const region = edition.edition;
  const currency = edition.baseCurrency;
  const records = samples[region];
  const [period, choose] = useState('2026-09');
  const [section, show] = useState<Section>(
    initial === 'settings'
      ? 'Policy & accounts'
      : initial === 'advances'
        ? 'Advances'
        : initial === 'payments'
          ? 'Payments'
          : initial === 'reports'
            ? 'Reports'
            : 'Employees & payslips',
  );
  const current = records.find((row) => row.period === period);
  if (!current) return null;
  const { ledger, people, payments } = current;
  const contributions = sumMoney(people.map((p) => p.employer));
  const totalDeductions = sumMoney(people.map((p) => p.deducted));
  const first = records[0];
  const last = records.at(-1);
  if (!first || !last) return null;
  const subsequent = records.filter((row) => row.period > period);
  const branch = region === 'MY' ? 'KUL-HQ' : 'DAC';
  const statutory = payments.filter((p) => p.code !== 'SALARY');
  return (
    <section className="stack payroll-workspace sample-pay">
      <PageHeading
        title="Sample payroll"
        icon={<FlaskConical size={20} />}
        subtitle={branch + ' · ' + currency + ' · September – November 2026'}
        actions={
          <Button variant="outline" onClick={close}>
            <ArrowLeft size={16} />
            Back to payroll
          </Button>
        }
      />
      <p className="payroll-walkthrough">
        <strong>Read-only rehearsal</strong> · Fictional staff and deductions. These results are
        separate from company balances.
      </p>
      <div className="sample-switch" role="group" aria-label="Earnings month">
        {records.map((row) => (
          <button
            type="button"
            key={row.period}
            aria-pressed={row.period === period}
            onClick={() => {
              choose(row.period);
            }}
          >
            {payrollMonth(row.period)}
          </button>
        ))}
      </div>
      <Figures
        currency={currency}
        values={{
          'Gross pay': current.gross,
          'Staff deductions': totalDeductions,
          'Advance recovered': current.recovery,
          'Net salaries paid': current.net,
        }}
      />
      <div className="sample-tabs" role="group" aria-label="Sample payroll sections">
        {sections.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={section === name}
            onClick={() => {
              show(name);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {section === 'Employees & payslips' && (
        <Panel title={'Payslips · ' + payrollMonth(period)} icon={<Users size={17} />}>
          <div className="payroll-slip-breakdown panel-body">
            {people.map((p) => (
              <section key={p.code} className="stack">
                <div>
                  <h3>{p.name}</h3>
                  <small>
                    {p.code} · {branch} · Sample employees
                  </small>
                </div>
                <Amounts
                  items={{
                    'Basic pay earned': p.basic,
                    Allowance: p.allowance,
                    Overtime: p.overtime,
                    Bonus: p.bonus,
                    'Gross pay': p.gross,
                    'Staff deductions': p.deducted,
                    'Advance recovered': p.recovered,
                  }}
                />
                <div className="payroll-slip-net">
                  Net paid
                  <strong>
                    {currency} {money(p.net)}
                  </strong>
                </div>
                <small>Employer contributions · {money(p.employer)}</small>
                {p.code === 'DEMO-02' && period === first.period && (
                  <small>
                    One paid leave day and one unpaid day. Basic pay reflects 29 of 30 days.
                  </small>
                )}
              </section>
            ))}
          </div>
        </Panel>
      )}
      {section === 'Advances' && (
        <Panel
          title={'Salary advances · ' + payrollMonth(period)}
          aside={
            <strong>
              {currency} {money(current.outstanding)} outstanding
            </strong>
          }
        >
          <div className="payroll-slip-breakdown panel-body">
            {people.map((p) => {
              const schedule = records.map((r) => ({
                date: r.period,
                label: payrollMonth(r.period),
                amount: r.people.find((x) => x.code === p.code)?.recovered ?? '0',
              }));
              const early = p.code === 'DEMO-02' ? last.ledger.received : '0';
              const amount = sumMoney([early, ...schedule.map((s) => s.amount)]);
              const due = sumMoney(
                subsequent.map((r) => r.people.find((x) => x.code === p.code)?.recovered ?? '0'),
              );
              return (
                <section key={p.code}>
                  <h3>{p.name}</h3>
                  <small>
                    {p.code === 'DEMO-01'
                      ? 'Bank · Three instalments'
                      : 'Cash · One deduction after early repayment'}
                  </small>
                  <Amounts
                    items={{
                      'Advance issued': amount,
                      'Early repayment': early,
                      ...Object.fromEntries(
                        schedule.map((s) => [
                          s.label + (s.date > period ? ' · later' : ''),
                          s.amount,
                        ]),
                      ),
                    }}
                  />
                  <div className="payroll-slip-net">
                    Balance after {payrollMonth(period)}
                    <strong>{money(due)}</strong>
                  </div>
                </section>
              );
            })}
          </div>
          <p className="panel-body">
            The December preview had no further instalments due.
            {region === 'BD'
              ? ' The BD test simulated elapsed months for recovery without backdating the cash journals.'
              : ''}
          </p>
        </Panel>
      )}
      {section === 'Payments' && (
        <Panel title={'Payments · ' + payrollMonth(period)} aside="1110 · Test payroll bank">
          <div className="panel-body payroll-slip-breakdown">
            <section>
              <h3>Settled amounts</h3>
              <Amounts
                items={Object.fromEntries(payments.map((pay) => [scheme(pay.code), pay.amount]))}
              />
              <div className="payroll-slip-net">
                Total paid
                <strong>
                  {currency} {money(sumMoney(payments.map((p) => p.amount)))}
                </strong>
              </div>
            </section>
            <section>
              <h3>Payables</h3>
              <Amounts
                items={{
                  'Salary accrued': current.net,
                  'Staff deductions': totalDeductions,
                  'Employer contributions': contributions,
                  'Salary owing after payment': subtractFinancialDecimals(
                    current.net,
                    payments.find((x) => x.code === 'SALARY')?.amount ?? '0',
                  ).toFixed(4),
                  'Contributions owing after payment': subtractFinancialDecimals(
                    sumMoney([totalDeductions, contributions]),
                    sumMoney(statutory.map((x) => x.amount)),
                  ).toFixed(4),
                }}
              />
            </section>
          </div>
        </Panel>
      )}
      {section === 'Reports' && (
        <Panel
          title={'Cumulative results through ' + payrollMonth(period)}
          aside={
            <span className="sample-ok">
              <BadgeCheck size={16} />
              Reconciled
            </span>
          }
        >
          <div className="panel-body stack">
            <p>
              Changes from the starting ledger after each test run. The month selector follows the
              earnings period, which can differ from the posting date.
            </p>
            <div className="payroll-slip-breakdown">
              <section>
                <h3>Income &amp; Expense</h3>
                <Amounts
                  items={{
                    'Salary expense': ledger.salary,
                    'Employer contributions': ledger.contributions,
                    'Total expense': sumMoney([ledger.salary, ledger.contributions]),
                  }}
                />
              </section>
              <section>
                <h3>Balance Sheet</h3>
                <Amounts
                  items={{
                    'Cash and bank change': ledger.liquid,
                    'Advance receivable': ledger.outstanding,
                    'Salary payable': ledger.wagesDue,
                    'Statutory payable': ledger.statutoryDue,
                  }}
                />
              </section>
              <section>
                <h3>Cash Book · Receipts and Payments</h3>
                <Amounts
                  items={{
                    'Early repayment received': ledger.received,
                    'Total paid including advances': ledger.paid,
                    'Net cash flow': ledger.liquid,
                  }}
                />
              </section>
              <section>
                <h3>Trial Balance</h3>
                <Amounts
                  items={{
                    Debits: ledger.dr,
                    Credits: ledger.cr,
                    Difference: subtractFinancialDecimals(ledger.dr, ledger.cr).toFixed(4),
                  }}
                />
              </section>
            </div>
          </div>
        </Panel>
      )}
      {section === 'Policy & accounts' && (
        <Panel title={'Sample policy · ' + region} aside="Effective 1 Sep 2026">
          <div className="panel-body payroll-slip-breakdown">
            <section>
              <h3>Sample employees</h3>
              <p>
                Monthly salary and recurring allowance. Unpaid leave is prorated by calendar days.
                Ticket commission is off. Advance deductions stop when the balance reaches zero.
              </p>
              <h4>Sample inputs for {payrollMonth(period)}</h4>
              <p>Fictional amounts per run for testing only. No statutory rates or tax advice.</p>
              <Amounts
                items={Object.fromEntries(statutory.map((p) => [scheme(p.code), p.amount]))}
              />
            </section>
            <section>
              <h3>Posting accounts</h3>
              <dl className="payroll-evidence">
                {accounts.map(([code, name]) => (
                  <div key={code}>
                    <dt>{name}</dt>
                    <dd>{code}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        </Panel>
      )}
    </section>
  );
}
