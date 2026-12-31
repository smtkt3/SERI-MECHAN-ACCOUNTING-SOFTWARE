import {
  payrollSchemeRuleSchema,
  payrollInputRowSchema,
  type PayrollRule,
  type PayrollInputRow,
  type PayrollAdvance,
  type PayrollRun,
} from '@erp/contracts';
import {
  divideFinancialDecimals,
  addFinancialDecimals,
  subtractFinancialDecimals,
  multiplyFinancialDecimals,
} from '@erp/financial-math';

export function sumMoney(values: string[]) {
  return values.reduce((a, b) => addFinancialDecimals(a, b).toFixed(4), '0.0000');
}

export function periodRows(runs: PayrollRun[], month: string, branch: string, year = false) {
  if (!month) return [];
  return runs.filter(
    (run) =>
      (year ? run.period.slice(0, 4) === month.slice(0, 4) : run.period === month) &&
      (!branch || (run.branch ?? '') === branch),
  );
}

export function monthlyTotals(runs: PayrollRun[]) {
  const posted = runs.filter((run) => run.state === 'posted');
  const total = (key: keyof PayrollRun['totals']) => sumMoney(posted.map((run) => run.totals[key]));
  const deductions = addFinancialDecimals(
    total('employeeContributions'),
    total('advances'),
  ).toFixed(4);
  const net = total('net');
  // A paid salary can still have unpaid contributions. Never infer unpaid salaries from a pending remittance.
  const known = posted.every((run) => run.settled === true || Array.isArray(run.payments));
  const paid = known
    ? sumMoney(
        posted.map((run) =>
          run.settled
            ? run.totals.net
            : sumMoney(
                (run.payments ?? [])
                  .filter((row) => row.code === 'SALARY')
                  .map((row) => row.amount),
              ),
        ),
      )
    : null;
  return {
    employees: posted.reduce((n, run) => n + run.employees, 0),
    gross: total('gross'),
    deductions,
    net,
    paid,
    open: paid === null ? null : subtractFinancialDecimals(net, paid).toFixed(4),
  };
}
export function employmentStatus(e: { startDate: string; endDate: string | null }, day: string) {
  return e.startDate > day ? 'Upcoming' : e.endDate && e.endDate < day ? 'Ended' : 'Active';
}

export function commissionFraction(percent: string) {
  return /^(?:100(?:\.0{1,4})?|(?:0|[1-9]\d?)(?:\.\d{1,4})?)$/.test(percent)
    ? multiplyFinancialDecimals(percent, '0.01').toFixed()
    : null;
}
export function advanceRegister<
  T extends Pick<
    PayrollAdvance,
    'amount' | 'recovered' | 'nextAmount' | 'balance' | 'kind' | 'state'
  >,
>(rows: T[], status: string) {
  const issued = (r: T) => r.kind === 'issue' && r.state === 'posted';
  const filtered = rows.filter(
    (r) =>
      !status || r.state === status || (status === 'open' && issued(r) && /[1-9]/.test(r.balance)),
  );
  const live = filtered.filter(issued);
  return {
    filtered,
    live,
    values: {
      'Advances paid': sumMoney(live.map((r) => r.amount)),
      Recovered: sumMoney(live.map((r) => r.recovered)),
      Outstanding: sumMoney(live.map((r) => r.balance)),
      'Next instalments': sumMoney(live.map((r) => r.nextAmount)),
    },
  };
}
export const leaveExceedsDays = (eligible: number | undefined, paid: number, unpaid: number) =>
  eligible !== undefined && paid + unpaid > eligible;

export function schemeSides(code: PayrollRule['code']) {
  return {
    employee: code !== 'HRD' && code !== 'GRATUITY',
    employer: code !== 'PCB' && code !== 'TDS',
  };
}
export function normalRow(row: Partial<PayrollInputRow>) {
  const optionalAmount = (value?: string) => (value === '' ? '0' : (value ?? '0'));
  return { ...row, overtime: optionalAmount(row.overtime), bonus: optionalAmount(row.bonus) };
}
export function adjustmentError(
  code: string,
  eligible: number | undefined,
  rules: Pick<PayrollRule, 'code'>[],
  row?: Partial<PayrollInputRow>,
) {
  const error = (field: string, message: string) => ({ field, message });
  if (
    row?.payableDays !== undefined &&
    (row.payableDays < 0 ||
      !Number.isInteger(row.payableDays) ||
      (eligible !== undefined && row.payableDays > eligible))
  )
    return error('payableDays', 'Enter whole days within the eligible employment period.');
  for (const key of ['overtime', 'bonus'] as const) {
    if (row?.[key] && !payrollInputRowSchema.safeParse({ code, [key]: row[key] }).success)
      return error(
        key,
        'Check ' + key + '. Use a non-negative amount with up to two decimal places.',
      );
  }
  if (
    (/[1-9]/.test((row?.bonus ?? '') + (row?.overtime ?? '')) ||
      (row?.payableDays !== undefined && row.payableDays !== eligible)) &&
    !row?.reference?.trim()
  )
    return error('reference', 'Add a reference for the adjustment.');
  for (const rule of rules) {
    const item = row?.certified?.find((i) => i.code === rule.code);
    for (const key of ['employee', 'employer'] as const) {
      if (!schemeSides(rule.code)[key]) continue;
      if (!item?.[key])
        return error(
          rule.code + key,
          'Enter the ' + rule.code + ' amount. Enter 0 only if confirmed.',
        );
      if (!payrollInputRowSchema.safeParse({ code, bonus: item[key] }).success)
        return error(
          rule.code + key,
          'Enter a non-negative ' + rule.code + ' amount with up to two decimal places.',
        );
    }
    if (!item?.reference.trim() || item.reference.trim().length > 240)
      return error(
        rule.code + 'reference',
        'Enter the ' + rule.code + ' calculation reference (up to 240 characters).',
      );
  }
  const parsed = payrollInputRowSchema.safeParse({ ...normalRow(row ?? {}), code });
  if (!parsed.success)
    return error(
      String(parsed.error.issues[0]?.path[0] ?? 'reference'),
      parsed.error.issues[0]?.message ?? 'Check adjustment.',
    );
  return undefined;
}
export function adjustmentIssue(...args: Parameters<typeof adjustmentError>) {
  return adjustmentError(...args)?.message ?? '';
}

export function paymentTotals(run: PayrollRun) {
  const payments = run.payments ?? [];
  const open = (run.dues ?? []).filter(
    (item) => !payments.some((payment) => payment.code === item.code),
  );
  const totals = (salary: boolean) =>
    sumMoney(open.filter((row) => (row.code === 'SALARY') === salary).map((row) => row.amount));
  return {
    'Salary paid': sumMoney(
      payments.filter((row) => row.code === 'SALARY').map((row) => row.amount),
    ),
    'Salary outstanding': totals(true),
    'Contributions paid': sumMoney(
      payments.filter((row) => row.code !== 'SALARY').map((row) => row.amount),
    ),
    'Contributions outstanding': totals(false),
  };
}

export function ruleProblem(rule: PayrollRule, salaryPayable: string) {
  if (!rule.reference.trim())
    return rule.method === 'excluded'
      ? 'Document why this scheme is excluded.'
      : 'Enter the calculation or schedule reference.';
  if (rule.method === 'excluded') return '';
  if (!rule.payableAccountId || rule.payableAccountId === salaryPayable)
    return 'Choose a statutory liability separate from salary payable.';
  if (!rule.earnings.length) return 'Select the earnings this scheme covers.';
  if (!payrollSchemeRuleSchema.safeParse(rule).success)
    return 'Check the percentage, cap, amounts and calculation reference.';
  if (rule.cap !== null && !/[1-9]/.test(rule.cap))
    return 'Enter a positive cap or leave it blank.';
  if (rule.method === 'schedule') {
    let last = '0';
    if (!rule.bands.length || rule.bands.at(-1)?.upTo !== null)
      return 'End the contribution table with an open band (*).';
    for (const [i, band] of rule.bands.entries()) {
      if (
        band.upTo === null
          ? i !== rule.bands.length - 1
          : !subtractFinancialDecimals(band.upTo, last).isPositive() ||
            subtractFinancialDecimals(band.upTo, last).isZero()
      )
        return 'Wage limits must increase, with * only at the end.';
      if (!schemeSides(rule.code).employee && /[1-9]/.test(band.employee))
        return 'Use 0 for the employee share of employer-only bands.';
      last = band.upTo ?? last;
    }
  }
  return '';
}
export function prepareRule(rule: PayrollRule, table?: string): PayrollRule {
  const rates = rule.method === 'rate';
  return {
    ...rule,
    employeeRate:
      rates && schemeSides(rule.code).employee
        ? (commissionFraction(rule.employeeRate) ?? '')
        : '0',
    employerRate: rates ? (commissionFraction(rule.employerRate) ?? '') : '0',
    payableAccountId: rule.method === 'excluded' ? null : rule.payableAccountId,
    cap: rates || rule.method === 'schedule' ? rule.cap : null,
    bands:
      rule.method !== 'schedule'
        ? []
        : table === undefined
          ? rule.bands
          : table
              .split(/\r?\n/)
              .filter((l) => l.trim())
              .map((line) => {
                const [upTo, employee, employer, ...extra] = line.split(',').map((v) => v.trim());
                return {
                  upTo: upTo === '*' ? null : (upTo ?? ''),
                  employee: employee ?? '',
                  employer: extra.length ? '' : (employer ?? ''),
                };
              }),
  };
}

export function revisionIssue(previous: string | undefined, next: string) {
  if (!previous || !next) return '';
  if (next < previous) return 'The effective date cannot precede the latest salary version.';
  return previous !== next && !next.endsWith('-01')
    ? 'Start a new salary version on the first day of a month.'
    : '';
}
export function attendanceDays(eligible: number | undefined, paid: string, unpaid: string) {
  if (
    eligible === undefined ||
    !/^\d+$/.test(paid) ||
    !/^\d+$/.test(unpaid) ||
    leaveExceedsDays(eligible, parseInt(paid, 10), parseInt(unpaid, 10))
  )
    return null;
  return eligible - parseInt(unpaid, 10);
}

export function advancePreview(amount: string, count: string, repayment?: string) {
  const valid = (v: string) => /^(0|[1-9]\d{0,13})(?:\.\d{1,2}0{0,2})?$/.test(v) && /[1-9]/.test(v);
  if (!valid(amount))
    return { error: 'Enter an amount greater than zero with up to two decimal places.' };
  if (repayment !== undefined) {
    if (!valid(repayment)) return { error: 'Enter a positive repayment amount.' };
    const left = subtractFinancialDecimals(amount, repayment);
    return left.isNegative()
      ? { error: 'Repayment exceeds the outstanding advance.' }
      : { balance: left.toFixed(2) };
  }
  if (
    !/^(?:[1-9]|[1-9]\d|1[01]\d|120)$/.test(count) ||
    multiplyFinancialDecimals(amount, '100').lt(count)
  )
    return { error: 'Choose 1 to 120 instalments with at least one cent each.' };
  let left = amount;
  const schedule: string[] = [];
  for (let n = parseInt(count, 10); n > 0; n--) {
    const next = divideFinancialDecimals(left, String(n)).toFixed(2, 4);
    schedule.push(next);
    left = subtractFinancialDecimals(left, next).toFixed(2);
  }
  const [first] = schedule;
  if (first === undefined) return { error: 'Choose at least one instalment.' };
  return { schedule, balance: subtractFinancialDecimals(amount, first).toFixed(2) };
}

export function payrollCheck(runs: PayrollRun[]) {
  const posted = runs.filter((r) => r.state === 'posted');
  const total = monthlyTotals(posted);
  const difference = subtractFinancialDecimals(
    subtractFinancialDecimals(total.gross, total.deductions),
    total.net,
  );
  const mismatch = posted.some(
    (r) =>
      !subtractFinancialDecimals(
        subtractFinancialDecimals(
          r.totals.gross,
          addFinancialDecimals(r.totals.employeeContributions, r.totals.advances),
        ),
        r.totals.net,
      ).isZero(),
  );
  return { matches: !mismatch && difference.isZero(), difference: difference.toFixed(4) };
}
export function paymentStage(run: PayrollRun) {
  if (run.state !== 'posted' || !run.payments || !run.dues) return '';
  const due = paymentTotals(run);
  if (/[1-9]/.test(due['Salary outstanding'])) return 'Salary outstanding';
  if (/[1-9]/.test(due['Contributions outstanding']))
    return /[1-9]/.test(due['Salary paid'])
      ? 'Salary paid · Contributions outstanding'
      : 'Contributions outstanding';
  return 'All payments recorded';
}
