import { describe, it, expect } from 'vitest';
import {
  payrollRunReviewSchema,
  payrollReviewSchema,
  payrollRunInputSchema,
  type PayrollRun,
  type PayrollRule,
} from '@erp/contracts';
import {
  payrollCheck,
  paymentStage,
  advancePreview,
  revisionIssue,
  attendanceDays,
  ruleProblem,
  prepareRule,
  normalRow,
  schemeSides,
  adjustmentError,
  paymentTotals,
  adjustmentIssue,
  advanceRegister,
  leaveExceedsDays,
  commissionFraction,
  monthlyTotals,
  periodRows,
  employmentStatus,
} from './payroll-summary';
export const run: PayrollRun = {
  id: 'a',
  period: '2026-10',
  branch: 'HQ',
  date: '2026-11-01',
  state: 'posted',
  canReview: false,
  canRelease: false,
  journalId: 'j',
  employees: 1,
  totals: {
    basic: '1000',
    bonus: '0',
    allowance: '0',
    commission: '0',
    commissionBase: '0',
    overtime: '0',
    employeeContributions: '19.0001',
    employerContributions: '12',
    advances: '100',
    gross: '1000',
    net: '880.9999',
  },
};
describe('payroll overview', () => {
  it('limits months and branches and excludes rejected and pending rows', () => {
    const rows = periodRows(
      [
        run,
        { ...run, state: 'pending' },
        { ...run, state: 'rejected' },
        { ...run, branch: 'PEN' },
        { ...run, period: '2026-09' },
      ],
      '2026-10',
      'HQ',
    );
    expect(rows).toHaveLength(3);
    expect(monthlyTotals(rows)).toEqual({
      employees: 1,
      gross: '1000.0000',
      deductions: '119.0001',
      net: '880.9999',
      paid: null,
      open: null,
    });
  });
  it('counts posted salary independent of statutory settlement', () => {
    const results = monthlyTotals([
      {
        ...run,
        payments: [
          { code: 'SALARY', date: run.date, reference: 'x', journalId: 'j', amount: '880.9999' },
        ],
      },
      { ...run, settled: true },
      { ...run, payments: [] },
    ]);
    expect(results).toMatchObject({ paid: '1761.9998', open: '880.9999', net: '2642.9997' });
  });
  it('keeps the final working day active and distinguishes future hires', () => {
    const e = { startDate: '2026-01-01', endDate: '2026-10-15' };
    expect(['2025-12-31', '2026-10-15', '2026-10-16'].map((d) => employmentStatus(e, d))).toEqual([
      'Upcoming',
      'Active',
      'Ended',
    ]);
  });
});

it('keeps repayments out of principal and filters cards with the register', () => {
  const issue = {
    amount: '100',
    balance: '80',
    recovered: '20',
    nextAmount: '40',
    kind: 'issue',
    state: 'posted',
  } as const;
  const rows = [
    issue,
    { ...issue, kind: 'repay' as const },
    { ...issue, balance: '0', recovered: '100', nextAmount: '0' },
    { ...issue, state: 'pending' as const },
  ];
  expect(advanceRegister(rows, 'open').values).toEqual({
    'Advances paid': '100.0000',
    Recovered: '20.0000',
    Outstanding: '80.0000',
    'Next instalments': '40.0000',
  });
  expect(advanceRegister(rows, 'pending').values.Outstanding).toBe('0.0000');
  expect(advanceRegister(rows, '').values.Recovered).toBe('120.0000');
});
it('validates combined leave and preserves commission precision', () => {
  expect(leaveExceedsDays(10, 5, 5)).toBe(false);
  expect(leaveExceedsDays(10, 5, 6)).toBe(true);
  expect(
    ['10', '0.0001', '99.9999', '100', '100.0001', '1e2', '-1', ''].map(commissionFraction),
  ).toEqual(['0.1', '0.000001', '0.999999', '1', null, null, null, null]);
});

it('checks each employee before the server preview', () => {
  expect(adjustmentIssue('E001', 20, [], { payableDays: 21 })).toContain('eligible');
  expect(adjustmentIssue('E001', 20, [{ code: 'PCB' }])).toContain('PCB');
  expect(adjustmentIssue('E001', 20, [], { bonus: '90' })).toContain('reference');
  expect(adjustmentIssue('E001', 20, [], { bonus: '90.555', reference: 'Annual bonus' })).toContain(
    'bonus',
  );
  expect(
    adjustmentIssue('E001', 20, [{ code: 'TDS' }], {
      certified: [{ code: 'TDS', employee: '10', employer: '0', reference: 'Worksheet' }],
    }),
  ).toBe('');
});

it('distinguishes cleared wages and open contributions in either payment order', () => {
  const dues: PayrollRun['dues'] = [
    { code: 'SALARY', amount: '4000' },
    { code: 'EPF', amount: '415' },
  ];
  const payments = dues.map((d) => ({ ...d, reference: 'B', date: run.date, journalId: 'posted' }));
  expect(paymentTotals({ ...run, dues, payments: payments.slice(0, 1) })).toEqual({
    'Salary paid': '4000.0000',
    'Salary outstanding': '0.0000',
    'Contributions paid': '0.0000',
    'Contributions outstanding': '415.0000',
  });
  expect(paymentTotals({ ...run, dues, payments: payments.slice(1) })).toMatchObject({
    'Salary outstanding': '4000.0000',
    'Contributions outstanding': '0.0000',
  });
});

it('keeps monthly and annual reports scoped to the branch and year', () => {
  const runs = [
    run,
    { ...run, period: '2026-09' },
    { ...run, period: '2025-10' },
    { ...run, branch: 'PEN' },
  ];
  expect(periodRows(runs, '2026-09', 'HQ')).toHaveLength(1);
  expect(periodRows(runs, '2026-09', 'HQ', true)).toHaveLength(2);
  expect(periodRows(runs, '2026-09', '', true)).toHaveLength(3);
  expect(periodRows(runs, '', '', true)).toHaveLength(0);
});

it('does not turn an unanswered deduction into a confirmed zero', () => {
  for (const code of ['PCB', 'TDS'] as const) {
    const row = {
      overtime: '',
      bonus: '',
      certified: [{ code, employee: '', employer: '0', reference: 'tax worksheet' }],
    };
    expect(normalRow(row)).toMatchObject({ overtime: '0', bonus: '0' });
    expect(adjustmentError('E1', 30, [{ code }], row)?.field).toBe(code + 'employee');
    row.certified = [{ code, employee: '0', employer: '0', reference: 'tax worksheet' }];
    expect(adjustmentIssue('E1', 30, [{ code }], row)).toBe('');
    expect(schemeSides(code).employer).toBe(false);
  }
  for (const code of ['GRATUITY', 'HRD'] as const) expect(schemeSides(code).employee).toBe(false);
  expect(adjustmentError('E1', 30, [], { overtime: '-5' })?.field).toBe('overtime');
});

it('checks rule readiness, percentages and employer-only bands', () => {
  const basic = {
    method: 'rate',
    code: 'PF',
    employeeRate: '5',
    employerRate: '7.125',
    rounding: 'cent',
    reference: 'manual',
    cap: null,
    bands: [],
    payableAccountId: crypto.randomUUID(),
    earnings: ['basic'],
  } satisfies PayrollRule;
  const prepared = prepareRule(basic);
  expect(prepared.employeeRate).toBe('0.05');
  expect(prepared.employerRate).toBe('0.07125');
  expect(ruleProblem(prepared, 'other')).toBe('');
  expect(ruleProblem(prepared, basic.payableAccountId)).toContain('liability');
  expect(ruleProblem(prepareRule({ ...basic, method: 'excluded', reference: '' }), '')).toContain(
    'why',
  );
  expect(
    ruleProblem(prepareRule({ ...basic, method: 'schedule', code: 'HRD' }, '100,1,2\n*,0,2'), ''),
  ).toContain('employee');
  expect(
    ruleProblem(prepareRule({ ...basic, method: 'schedule', code: 'EPF' }, '100,1,2\n*,2,3'), ''),
  ).toBe('');
});

it('keeps paid leave in pay and checks revision dates', () => {
  expect(attendanceDays(30, '4', '2')).toBe(28);
  for (const v of ['1.5', '-2', '', '29']) expect(attendanceDays(30, '2', v)).toBeNull();
  expect(revisionIssue('2026-02-09', '2026-02-09')).toBe('');
  expect(revisionIssue('2026-02-09', '2026-03-01')).toBe('');
  expect(revisionIssue('2026-02-09', '2026-03-02')).toContain('first day');
  expect(revisionIssue('2026-02-09', '2026-02-01')).toContain('precede');
});

it('matches payroll plan rounding, limits and early repayment', () => {
  expect(advancePreview('100', '3').schedule).toEqual(['33.33', '33.34', '33.33']);
  expect(advancePreview('100.0000', '1', '45').balance).toBe('55.00');
  expect(advancePreview('100', '1', '101').error).toContain('exceeds');
  expect(advancePreview('0.01', '3').error).toBeTruthy();
  expect(advancePreview('100', '121').error).toBeTruthy();
});

it('submits only normalised preview inputs and checks operation IDs', () => {
  const row = normalRow({
    code: 'E1',
    overtime: '',
    bonus: '1000',
    reference: 'Test',
    certified: [{ code: 'TDS', employee: '500', employer: '0', reference: 'Test' }],
  });
  const request = {
    period: '2026-11',
    accountingDate: '2026-12-27',
    adjustments: [row],
    operationId: crypto.randomUUID(),
  };
  expect(payrollRunInputSchema.parse(request).adjustments[0]?.overtime).toBe('0');
  expect(payrollRunInputSchema.safeParse({ ...request, adjustments: [row, row] }).success).toBe(
    false,
  );
  expect(payrollRunInputSchema.safeParse({ ...request, previewDigest: 'stale' }).success).toBe(
    false,
  );
});

it('separates payroll referrals from advance approval and requires reasons', () => {
  const base = { operationId: crypto.randomUUID(), digest: 'a'.repeat(64) };
  const referral = {
    ...base,
    decision: 'refer',
    reviewerId: crypto.randomUUID(),
    reason: 'Please check salary revisions',
  };
  expect(payrollRunReviewSchema.safeParse(referral).success).toBe(true);
  expect(payrollReviewSchema.safeParse(referral).success).toBe(false);
  for (const decision of ['reject', 'return', 'refer'])
    expect(payrollRunReviewSchema.safeParse({ ...base, decision }).success).toBe(false);
  expect(payrollRunReviewSchema.safeParse({ ...base, decision: 'approve' }).success).toBe(true);
});

it('checks each posted pay equation even when two errors cancel', () => {
  expect(payrollCheck([run, { ...run, state: 'rejected' }]).matches).toBe(true);
  expect(
    payrollCheck(
      ['881.9999', '879.9999'].map((net) => ({ ...run, totals: { ...run.totals, net } })),
    ),
  ).toEqual({ matches: false, difference: '0.0000' });
  const salary = {
    code: 'SALARY',
    amount: '3000',
    journalId: 'j',
    date: run.date,
    reference: 'bank',
  } as const;
  const dues = [salary, { code: 'TDS' as const, amount: '500' }];
  expect(paymentStage({ ...run, dues, payments: [] })).toBe('Salary outstanding');
  expect(paymentStage({ ...run, dues, payments: [salary] })).toContain('Contributions outstanding');
  expect(paymentStage({ ...run, dues: [salary], payments: [salary] })).toBe(
    'All payments recorded',
  );
});
