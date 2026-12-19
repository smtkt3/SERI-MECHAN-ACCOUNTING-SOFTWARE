import {
  payrollCountrySchemes,
  type PayrollPolicyInput,
  type PayrollRun,
  type PayrollSlip,
  type PayrollTotals,
  type PayrollWorkspace,
} from '@erp/contracts';
import { addFinancialDecimals } from '@erp/financial-math';

const demoId = (number: number) => 'fefefefe-0000-7000-8003-' + String(number).padStart(12, '0');

const accounts = [
  {
    id: demoId(101),
    code: '6101',
    name: 'Salary expense',
    classification: 'expense',
    subtype: null,
  },
  {
    id: demoId(102),
    code: '6102',
    name: 'Ticket commission expense',
    classification: 'expense',
    subtype: null,
  },
  {
    id: demoId(103),
    code: '6103',
    name: 'Employer contributions',
    classification: 'expense',
    subtype: null,
  },
  {
    id: demoId(104),
    code: '2201',
    name: 'Salary payable',
    classification: 'liability',
    subtype: null,
  },
  {
    id: demoId(105),
    code: '1103',
    name: 'Payroll bank',
    classification: 'asset',
    subtype: 'bank_account',
  },
  { id: demoId(106), code: '1305', name: 'Staff advances', classification: 'asset', subtype: null },
  {
    id: demoId(107),
    code: '2202',
    name: 'Salary withholding payable',
    classification: 'liability',
    subtype: null,
  },
  {
    id: demoId(108),
    code: '2203',
    name: 'Provident fund payable',
    classification: 'liability',
    subtype: null,
  },
  {
    id: demoId(109),
    code: '2204',
    name: 'Gratuity payable',
    classification: 'liability',
    subtype: null,
  },
];

const groupName = 'Dhaka staff · Sample';
const mapForScheme = { TDS: demoId(107), PF: demoId(108), GRATUITY: demoId(109) };
const rules: PayrollPolicyInput['profiles'][number]['rules'] = payrollCountrySchemes.BD.map(
  (code) => ({
    code,
    method: 'certified',
    payableAccountId: mapForScheme[code],
    earnings:
      code === 'TDS' ? ['basic', 'allowance', 'overtime', 'bonus', 'commission'] : ['basic'],
    employeeRate: '0',
    employerRate: '0',
    rounding: 'cent',
    cap: null,
    bands: [],
    reference: 'Illustrative certified worksheet',
  }),
);

const branch = { id: demoId(10), name: 'Dhaka' };
const staff = [
  { id: demoId(20), name: 'Nusrat Rahman' },
  { id: demoId(21), name: 'Imran Hasan' },
];
const employees: NonNullable<PayrollWorkspace['employees']> = staff.map((person, i) => ({
  id: demoId(30 + i),
  version: 1,
  code: `DAC-00${String(i + 1)}`,
  name: person.name,
  startDate: '2025-01-01',
  effectiveFrom: '2025-01-01',
  endDate: null,
  branchId: branch.id,
  operatorId: person.id,
  profile: groupName,
  basic: i === 0 ? '17000.00' : '13000.00',
  allowance: '1500.00',
  commissionRate: '0.10',
}));
const first: PayrollTotals = {
  basic: '17000.00',
  allowance: '1500.00',
  overtime: '1100.00',
  bonus: '1000.00',
  commission: '2000.00',
  commissionBase: '20000.00',
  gross: '22600.00',
  employeeContributions: '950.00',
  employerContributions: '1250.00',
  advances: '200.00',
  net: '21450.00',
};
const second: PayrollTotals = {
  basic: '13000.00',
  allowance: '1500.00',
  overtime: '100.00',
  bonus: '1000.00',
  commission: '800.00',
  commissionBase: '8000.00',
  gross: '16400.00',
  employeeContributions: '650.00',
  employerContributions: '650.00',
  advances: '300.00',
  net: '15450.00',
};
const totals = { ...first };
for (const key of Object.keys(totals) as (keyof PayrollTotals)[]) {
  totals[key] = addFinancialDecimals(first[key], second[key]).toFixed(2);
}

const ids = [
  '01937000-0011-7000-8000-000000000018',
  '01937000-0011-7000-8000-000000000019',
] as const;

export function samplePayroll(day: string, settled: boolean): PayrollRun {
  const date = new Date(day.slice(0, 7) + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() - (settled ? 1 : 0), 0);
  const end = date.toISOString().slice(0, 10);
  const dues: NonNullable<PayrollRun['dues']> = [
    { code: 'SALARY', amount: totals.net },
    { code: 'PF', amount: '3000.00' },
    { code: 'TDS', amount: '100.00' },
    { code: 'GRATUITY', amount: '400.00' },
  ];
  const slips: PayrollSlip[] = employees.map((employee, i) => {
    const example = i === 0 ? first : second;
    return {
      ...example,
      id: employee.id,
      code: employee.code,
      name: employee.name,
      payableDays: date.getUTCDate(),
      periodDays: date.getUTCDate(),
      rules: [
        {
          code: 'PF',
          base: example.basic,
          employee: i === 0 ? '850.00' : '650.00',
          employer: i === 0 ? '850.00' : '650.00',
          reference: 'Sample provident fund register',
        },
        {
          code: 'TDS',
          base: example.gross,
          employee: i === 0 ? '100.00' : '0.00',
          employer: '0.00',
          reference: 'Sample withholding worksheet',
        },
        {
          code: 'GRATUITY',
          base: example.basic,
          employee: '0.00',
          employer: i === 0 ? '400.00' : '0.00',
          reference: 'Sample gratuity calculation',
        },
      ],
      commissionSources:
        i === 0
          ? [
              { id: demoId(40), kind: 'sale', number: 'SAMPLE-DAC-401', amount: '25000.00' },
              { id: demoId(41), kind: 'refund', number: 'SAMPLE-DAC-402', amount: '-5000.00' },
            ]
          : [{ id: demoId(42), kind: 'sale', number: 'SAMPLE-DAC-403', amount: '8000.00' }],
    };
  });
  return {
    id: ids[settled ? 1 : 0],
    period: end.slice(0, 7),
    date: end,
    state: settled ? 'posted' : 'pending',
    walkthrough: true,
    employees: employees.length,
    totals,
    slips,
    canReview: false,
    canRelease: false,
    journalId: settled ? demoId(200) : null,
    journalReference: settled ? 'SAMPLE-DAC-PR-001' : undefined,
    dues,
    payments: settled
      ? dues.map((due, i) => ({
          ...due,
          date: end,
          reference: `SAMPLE-DAC-PAY-00${String(i + 1)}`,
          journalId: demoId(201 + i),
        }))
      : [],
  };
}

export function payrollScreenData(path: string, tab = 'overview', day: string): unknown {
  if (path === 'business/payroll/runs/' + ids[0]) return samplePayroll(day, false);
  if (path === 'business/payroll/runs/' + ids[1]) return samplePayroll(day, true);
  if (path !== 'business/payroll') return undefined;
  const data: PayrollWorkspace = {
    country: 'BD',
    currency: 'BDT',
    companyDay: day,
    canPrepare: false,
    walkthrough: true,
  };
  if (tab === 'overview' || tab === 'reports') {
    data.runs = [false, true].map((settled) => {
      const { slips: _employeeDetail, ...item } = samplePayroll(day, settled);
      return item;
    });
  } else if (tab === 'employees') {
    data.branches = [branch];
    data.staff = staff;
    data.employees = employees;
    data.profiles = [{ name: groupName, rules }];
  } else if (tab === 'settings') {
    const activePolicy = {
      version: 1,
      effectiveFrom: '2025-01-01',
      professionalReference: 'Walkthrough worksheet',
    };
    data.accounts = accounts;
    data.activePolicy = activePolicy;
    data.policy = {
      ...activePolicy,
      state: 'approved',
      canReview: false,
      accounts: {
        salaryExpense: demoId(101),
        commissionExpense: demoId(102),
        employerExpense: demoId(103),
        salaryPayable: demoId(104),
        bank: demoId(105),
        advances: demoId(106),
      },
      profiles: [{ name: groupName, rules }],
    };
  }
  return data;
}
