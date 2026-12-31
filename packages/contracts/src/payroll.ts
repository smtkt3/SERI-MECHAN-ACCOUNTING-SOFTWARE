import { z } from 'zod';
import { IsoDateStringSchema } from './accounting';

const id = z.uuid();
const amount = z.string().regex(/^(0|[1-9][0-9]{0,13})(\.[0-9]{1,2}0{0,2})?$/);
const fraction = z.string().regex(/^(0(\.[0-9]{1,6})?|1(\.0{1,6})?)$/);
const text = (max: number) => z.string().trim().min(1).max(max);
const integer = z.number().int().min(0).max(2147483646);
export const payrollCountrySchema = z.enum(['MY', 'BD']);
export const payrollSchemeSchema = z.enum([
  'EPF',
  'SOCSO',
  'EIS',
  'PCB',
  'HRD',
  'TDS',
  'PF',
  'GRATUITY',
]);
export const payrollSchemeLabels = {
  EPF: { label: 'EPF / KWSP', source: 'https://www.kwsp.gov.my/en/epf-act-1991-third-schedule' },
  SOCSO: {
    label: 'SOCSO / PERKESO',
    source: 'https://www.perkeso.gov.my/en/our-services/employer-employee/contributions.html',
  },
  EIS: {
    label: 'EIS / SIP',
    source: 'https://www.perkeso.gov.my/en/our-services/employer-employee/contributions.html',
  },
  PCB: {
    label: 'PCB / MTD',
    source: 'https://www.hasil.gov.my/majikan/jadual-pcb-dan-spesifikasi-data/',
  },
  HRD: {
    label: 'HRD Corp levy',
    source: 'https://supportcentre.hrdcorp.gov.my/portal/en/kb/articles/hrd-levy',
  },
  TDS: {
    label: 'Employment tax withholding',
    source: 'https://nbr.gov.bd/regulations/rules/income-tax-rules/ban/contents/eng',
  },
  PF: {
    label: 'Provident fund',
    source: 'https://bdlaws.minlaw.gov.bd/act-details-952.html?lang=en',
  },
  GRATUITY: {
    label: 'Gratuity',
    source: 'https://bdlaws.minlaw.gov.bd/act-details-952.html?lang=en',
  },
} as const;
export const payrollCountrySchemes = {
  MY: ['EPF', 'SOCSO', 'EIS', 'PCB', 'HRD'],
  BD: ['TDS', 'PF', 'GRATUITY'],
} as const;
const earning = z.enum(['basic', 'allowance', 'overtime', 'bonus', 'commission']);
export const payrollBandSchema = z.strictObject({
  upTo: amount.nullable(),
  employee: amount,
  employer: amount,
});
export const payrollSchemeRuleSchema = z.strictObject({
  code: payrollSchemeSchema,
  method: z.enum(['schedule', 'rate', 'certified', 'excluded']),
  payableAccountId: id.nullable(),
  earnings: z
    .array(earning)
    .max(5)
    .refine((values) => new Set(values).size === values.length),
  employeeRate: fraction,
  employerRate: fraction,
  cap: amount.nullable(),
  rounding: z.enum(['cent', 'whole_up']),
  bands: z.array(payrollBandSchema).max(1500),
  reference: text(300),
});
export const payrollEmployeeSchema = z
  .strictObject({
    operationId: id,
    id: id.optional(),
    expectedVersion: integer,
    code: z
      .string()
      .trim()
      .regex(/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,30})?$/),
    name: text(160),
    startDate: IsoDateStringSchema,
    endDate: IsoDateStringSchema.nullable(),
    effectiveFrom: IsoDateStringSchema,
    branchId: id.nullable(),
    operatorId: id.nullable(),
    profile: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/),
    basic: amount,
    allowance: amount,
    commissionRate: fraction,
  })
  .refine(
    (row) =>
      (!row.endDate || row.endDate >= row.startDate) &&
      row.effectiveFrom >= row.startDate &&
      (!row.endDate || row.effectiveFrom <= row.endDate) &&
      (row.operatorId !== null || !/[1-9]/.test(row.commissionRate)),
    {
      error: 'Use valid employment dates and link any commission rate to a company staff account.',
    },
  );
export const payrollAccountsSchema = z.strictObject({
  salaryExpense: id,
  commissionExpense: id,
  employerExpense: id,
  salaryPayable: id,
  bank: id,
  advances: id.nullable(),
});
export const payrollPolicySchema = z.strictObject({
  operationId: id,
  expectedVersion: integer,
  effectiveFrom: IsoDateStringSchema,
  accounts: payrollAccountsSchema,
  profiles: z
    .array(
      z.strictObject({
        name: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/),
        rules: z.array(payrollSchemeRuleSchema).min(3).max(5),
      }),
    )
    .min(1)
    .max(12),
});
export const payrollPolicyApprovalSchema = z.strictObject({
  operationId: id,
  expectedVersion: integer,
  professionalReference: text(300).min(10),
});
const certifiedAmount = z.strictObject({
  code: payrollSchemeSchema,
  employee: amount,
  employer: amount,
  reference: text(240),
});
export const payrollInputRowSchema = z
  .strictObject({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/),
    payableDays: z.number().int().min(0).max(31).optional(),
    overtime: amount.default('0'),
    bonus: amount.default('0'),
    advanceRecovery: z
      .string()
      .regex(/^0(?:\.0{1,4})?$/, 'Advances are calculated from posted payments.')
      .default('0'),
    reference: text(240).optional(),
    certified: z.array(certifiedAmount).max(8).default([]),
  })
  .refine(({ certified }) => new Set(certified.map(({ code }) => code)).size === certified.length, {
    error: 'Enter a certified amount once per scheme.',
  });
export const payrollRunInputSchema = z
  .strictObject({
    operationId: id,
    period: z.string().regex(/^[2-9][0-9]{3}-(0[1-9]|1[0-2])$/),
    accountingDate: IsoDateStringSchema,
    previewDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    adjustments: z.array(payrollInputRowSchema).max(200),
  })
  .refine(
    ({ adjustments }) =>
      new Set(adjustments.map((row) => row.code.toUpperCase())).size === adjustments.length,
    {
      error: 'Enter one row per employee.',
    },
  );
export const payrollReviewSchema = z
  .strictObject({
    operationId: id,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['approve', 'reject']),
    reason: text(500).min(10).optional(),
  })
  .refine((value) => value.decision !== 'reject' || value.reason !== undefined, {
    error: 'Supply a rejection reason.',
  });
export const payrollRunReviewSchema = z
  .strictObject({
    operationId: id,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['approve', 'reject', 'return', 'refer', 'confirm']),
    reason: text(500).min(10).optional(),
    reviewerId: id.optional(),
  })
  .refine((v) => (v.decision === 'refer') === (v.reviewerId !== undefined), {
    error: 'Choose an additional reviewer only when requesting a second review.',
  })
  .refine((v) => !['return', 'reject', 'refer'].includes(v.decision) || !!v.reason, {
    error: 'Give a reason of at least 10 characters.',
  });
export interface PayrollTask {
  kind: 'policy' | 'review' | 'additional' | 'returned' | 'payment' | 'advance' | 'disburse';
  id?: string;
  period?: string;
}
export const payrollSettlementSchema = z.strictObject({
  operationId: id,
  code: z.union([z.literal('SALARY'), payrollSchemeSchema]),
  date: IsoDateStringSchema,
  amount,
  reference: text(150),
  backdateReason: text(500).min(10).optional(),
});
const payrollMonthSchema = z.string().regex(/^[2-9][0-9]{3}-(0[1-9]|1[0-2])$/);
const recoveryPlan = {
  firstMonth: payrollMonthSchema,
  instalments: z.number().int().min(1).max(120),
};
const movement = {
  operationId: id,
  employeeId: id,
  amount: amount.refine((v) => /[1-9]/.test(v), 'Enter a positive amount.'),
  accountId: id,
  date: IsoDateStringSchema,
  reference: text(150),
  note: text(300).optional(),
};
export const payrollAdvanceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...movement, kind: z.literal('issue'), ...recoveryPlan }),
  z.strictObject({ ...movement, kind: z.literal('repay'), advanceId: id }),
  z.strictObject({
    operationId: id,
    employeeId: id,
    kind: z.literal('reschedule'),
    advanceId: id,
    note: text(300),
    ...recoveryPlan,
  }),
]);
export const payrollAdvanceReleaseSchema = z.strictObject({
  operationId: id,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  backdateReason: text(500).min(10).optional(),
});
export const payrollAttendanceSchema = z.strictObject({
  operationId: id,
  period: payrollMonthSchema,
  employeeId: id,
  expectedVersion: integer,
  unpaidDays: z.number().int().min(0).max(31),
  paidLeave: z.number().int().min(0).max(31),
  overtime: amount,
  reference: text(240),
});
export const payrollPathSchema = z.strictObject({ id });
export const payrollViewSchema = z
  .strictObject({
    tab: z
      .enum(['tasks', 'overview', 'employees', 'settings', 'batch', 'advances', 'reports'])
      .default('overview'),
    period: z
      .string()
      .regex(/^[2-9][0-9]{3}-(0[1-9]|1[0-2])$/)
      .optional(),
  })
  .refine(({ tab, period }) => tab === 'batch' || tab === 'reports' || period === undefined, {
    error: 'The payroll month applies only to payroll preparation.',
  });
export const payrollPermissions = [
  'payroll.run.prepare',
  'payroll.run.approve',
  'payroll.run.release',
] as const;
export type PayrollCountry = z.infer<typeof payrollCountrySchema>;
export type PayrollScheme = z.infer<typeof payrollSchemeSchema>;
export type PayrollRule = z.infer<typeof payrollSchemeRuleSchema>;
export type PayrollEmployeeInput = z.infer<typeof payrollEmployeeSchema>;
export type PayrollPolicyInput = z.infer<typeof payrollPolicySchema>;
export type PayrollRunInput = z.infer<typeof payrollRunInputSchema>;
export type PayrollInputRow = z.infer<typeof payrollInputRowSchema>;

export interface PayrollTotals {
  gross: string;
  basic: string;
  allowance: string;
  overtime: string;
  bonus: string;
  commission: string;
  commissionBase: string;
  employeeContributions: string;
  employerContributions: string;
  advances: string;
  net: string;
}

export interface PayrollSlip extends PayrollTotals {
  recoveries?: { id: string; amount: string; reference: string; remaining: string }[];
  paidLeave?: number;
  unpaidDays?: number;
  id: string;
  code: string;
  name: string;
  payableDays: number;
  periodDays: number;
  rules: {
    code: PayrollScheme;
    base: string;
    employee: string;
    employer: string;
    reference: string;
  }[];
  commissionSources: { id: string; kind: string; number: string | null; amount: string }[];
}

export interface PayrollRun {
  referred?: boolean;
  returned?: boolean;
  reviewNote?: string | null;
  reviewers?: { id: string; name: string }[];
  assignedName?: string | null;
  reviewRequestedAt?: string | null;
  people?: Pick<PayrollSlip, 'name' | 'code' | 'commission' | 'advances' | 'gross' | 'net'>[];
  branch?: string | null;
  id: string;
  period: string;
  date: string;
  state: 'pending' | 'posted' | 'rejected';
  digest?: string;
  totals: PayrollTotals;
  employees: number;
  canReview: boolean;
  canRelease: boolean;
  journalId: string | null;
  journalReference?: string;
  walkthrough?: true;
  settled?: boolean;
  slips?: PayrollSlip[];
  payments?: {
    code: PayrollScheme | 'SALARY';
    amount: string;
    reference: string;
    date: string;
    journalId: string;
  }[];
  dues?: { code: PayrollScheme | 'SALARY'; amount: string }[];
  reason?: string | null;
}
export interface PayrollAdvance {
  id: string;
  employeeId: string;
  employee: string;
  branch: string | null;
  kind: 'issue' | 'repay' | 'reschedule';
  state: 'pending' | 'approved' | 'posted' | 'rejected';
  amount: string;
  date: string;
  reference: string;
  note?: string;
  account: string;
  advanceId: string | null;
  firstMonth: string | null;
  instalments: number | null;
  balance: string;
  recovered: string;
  nextAmount: string;
  nextMonth: string | null;
  journalId: string | null;
  digest: string;
  canReview: boolean;
  canRelease: boolean;
  history: { period: string; amount: string; runId: string }[];
}
export interface PayrollWorkspace {
  summary?: { salary: string; statutory: string; advances: string };
  advanceRows?: PayrollAdvance[];
  advanceAccount?: string | null;
  branchId?: string | null;
  canReview?: boolean;
  canRelease?: boolean;
  setup?: { employees: number; approved: boolean; draft: boolean; advanceAccount: boolean };
  country: PayrollCountry | null;
  currency: string;
  companyDay: string;
  canPrepare: boolean;
  walkthrough?: true;
  staff?: { id: string; name: string }[];
  branches?: { id: string; name: string }[];
  employees?: (Omit<PayrollEmployeeInput, 'operationId' | 'expectedVersion'> & {
    attendance?: {
      unpaidDays: number;
      paidLeave: number;
      overtime: string;
      version: number;
      reference: string;
    } | null;
    scheduled?: string;
    eligibleDays?: number;
    revisions?: { effectiveFrom: string; basic: string; allowance: string; version: number }[];
    id: string;
    version: number;
  })[];
  accounts?: {
    id: string;
    code: string;
    name: string;
    classification: string;
    subtype: string | null;
  }[];
  activePolicy?: { version: number; effectiveFrom: string; professionalReference: string };
  profiles?: PayrollPolicyInput['profiles'];
  policy?: {
    version: number;
    state: string;
    effectiveFrom: string;
    accounts: PayrollPolicyInput['accounts'];
    profiles: PayrollPolicyInput['profiles'];
    canReview: boolean;
  };
  runs?: PayrollRun[];
}
