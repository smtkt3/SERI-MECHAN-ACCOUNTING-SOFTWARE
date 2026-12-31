import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import type {
  PayrollAction,
  PayrollRepository,
  PayrollScope,
} from '../application/payroll.service';

const failures: Record<string, [number, string]> = {
  PAYROLL_REVIEW_ROUTE: [
    409,
    'This review assignment is unavailable or has changed. Refresh and check who can review this payroll.',
  ],
  PAYROLL_ADVANCE_ACCOUNT: [
    422,
    'Map a staff advances account in Payroll Settings and choose an active cash or bank account.',
  ],
  PAYROLL_ADVANCE_SCHEDULE: [
    422,
    'Choose a recovery month on or after the advance and after any payroll already submitted.',
  ],
  PAYROLL_ADVANCE_BALANCE: [
    409,
    'This advance changed or the repayment exceeds its outstanding balance. Refresh and check the amount.',
  ],
  PAYROLL_ATTENDANCE: [422, 'Check employment dates, paid leave and unpaid days for this month.'],
  PAYROLL_MONTH_TAKEN: [
    409,
    'There is already a submitted or posted payroll for an employee in this month. Open the existing run.',
  ],
  PAYROLL_PREVIEW_CHANGED: [
    409,
    'Calculate the payroll preview again. The amounts or inputs have changed.',
  ],
  PAYROLL_BRANCH_VIEW: [422, 'Use the branch view where this payroll was prepared.'],
  PAYROLL_ADVANCE_MANUAL: [422, 'Use Salary Advance to schedule deductions.'],
  PAYROLL_EMPLOYEE_BRANCH: [
    422,
    'Use the employee’s assigned branch. Resolve any outstanding advances before changing branches.',
  ],
  PAYROLL_FORBIDDEN: [403, 'Your company role does not have access to this payroll action.'],
  MFA_ASSURANCE_REQUIRED: [
    403,
    'Verify your identity with the authenticator before saving payroll changes.',
  ],
  PAYROLL_SEPARATION_REQUIRED: [
    403,
    'Use a different authorised staff account for preparation, approval and release.',
  ],
  PAYROLL_APPROVAL_REQUIRED: [
    403,
    'The ledger requires the approved payroll evidence for this batch.',
  ],
  PAYROLL_NOT_FOUND: [404, 'Payroll record not found in this company.'],
  PAYROLL_CONFLICT: [
    409,
    'This record or operation changed. Refresh the payroll workspace and try again.',
  ],
  PAYROLL_RUN_CHANGED: [
    409,
    'Salary, statutory rules or commission sources changed. Reject this run and prepare it again.',
  ],
  PAYROLL_COUNTRY_REQUIRED: [
    422,
    'Assign the legal company an explicit Malaysian or Bangladeshi edition first.',
  ],
  PAYROLL_MAPPING_REQUIRED: [
    422,
    'Review the payroll posting accounts and statutory liabilities in Payroll Settings.',
  ],
  PAYROLL_POLICY_INVALID: [
    422,
    'Review the country schemes, contribution bases and source references for each staff group.',
  ],
  PAYROLL_SCHEDULE_INCOMPLETE: [
    422,
    'Contribution bands must be ordered by salary and end with an open upper band.',
  ],
  PAYROLL_POLICY_REQUIRED: [422, 'An approved payroll policy for this month is required.'],
  PAYROLL_PROFILE_REQUIRED: [
    422,
    'An eligible employee has no matching group in the approved payroll policy.',
  ],
  PAYROLL_STAFF_SCOPE: [422, 'Use an active branch and staff member from this company.'],
  PAYROLL_CLOSED_HISTORY: [422, 'Choose an effective date after the last posted payroll month.'],
  PAYROLL_EFFECTIVE_DATE: [
    422,
    'Use a valid effective date and start later salary or policy versions on the first of a month.',
  ],
  PAYROLL_PERIOD_DATE: [
    422,
    'Use an accounting date on or after the last day of the payroll month.',
  ],
  PAYROLL_BACKDATE_APPROVAL: [
    403,
    'An authorised backdate approver and a reason are required to post on an earlier date.',
  ],
  PAYROLL_ADJUSTMENT_EVIDENCE: [422, 'Check payable days and add a reference for each adjustment.'],
  PAYROLL_CERTIFIED_AMOUNT_REQUIRED: [
    422,
    'Enter each certified statutory amount and its calculation reference.',
  ],
  PAYROLL_NO_ELIGIBLE_EMPLOYEES: [422, 'No employees are eligible in this month.'],
  PAYROLL_EMPLOYEE_LIMIT: [422, 'A payroll run supports up to 200 eligible employees.'],
  PAYROLL_DUPLICATE_COMMISSION_OPERATOR: [
    422,
    'Link each commissioned staff account to one payroll employee.',
  ],
  PAYROLL_ADJUSTMENT_EMPLOYEE: [
    422,
    'An adjustment references an employee who is ineligible for the month.',
  ],
  PAYROLL_NEGATIVE_NET: [422, 'Deductions exceed an employee’s gross pay.'],
  PAYROLL_EMPTY_TOTAL: [
    422,
    'Enter pay or an employer contribution before submitting a payroll run.',
  ],
  PAYROLL_SETTLEMENT_EVIDENCE: [
    422,
    'Confirm the exact outstanding amount, a valid payment date and the unique bank reference.',
  ],
};

@Injectable()
export class PrismaPayroll implements PayrollRepository {
  constructor(private readonly database: DatabaseLifecycleService) {}

  async execute(scope: PayrollScope, action: PayrollAction, target: string | null, input: object) {
    try {
      return await this.database.runInTenantTransaction(
        {
          scopeLevel: 'company',
          tenantId: scope.tenantId,
          companyId: scope.companyId,
          actorId: scope.actorId,
        },
        async (tx) => {
          await tx.$queryRaw(Prisma.sql`SELECT set_config('app.verified_aal',${scope.aal},true)`);
          const [row] = await tx.$queryRaw<
            { payload: unknown }[]
          >(Prisma.sql`SELECT business.payroll_access(
          ${scope.subject},${scope.aal},${scope.correlation},${action},${target}::uuid,${JSON.stringify(input)}::jsonb) AS payload`);
          return row?.payload;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      if (error instanceof DomainRuleViolationError) throw error;
      const meta = error instanceof Prisma.PrismaClientKnownRequestError ? error.meta : undefined;
      const driver = meta?.driverAdapterError as
        | {
            cause?: { originalMessage?: string; originalCode?: string };
          }
        | undefined;
      const diagnostic =
        driver?.cause?.originalMessage ?? (error instanceof Error ? error.message : '');
      const state =
        driver?.cause?.originalCode ?? (typeof meta?.code === 'string' ? meta.code : '');
      const known = /\b(?:PAYROLL_[A-Z_]+|MFA_ASSURANCE_REQUIRED)\b/.exec(diagnostic)?.[0];
      const code =
        known && failures[known] ? known : state === '23505' ? 'PAYROLL_CONFLICT' : undefined;
      const failure = code ? failures[code] : undefined;
      if (code && failure) {
        const [statusCode, message] = failure;
        throw new DomainRuleViolationError({
          code,
          statusCode,
          message,
          slug: code.toLowerCase().replaceAll('_', '-'),
        });
      }
      if (state === '23514' || state === '42501') {
        throw new DomainRuleViolationError({
          code: 'PAYROLL_LEDGER_CONTROL',
          statusCode: 422,
          slug: 'payroll-ledger-control',
          message:
            'The ledger rejected this payroll action. Check the fiscal period, posting configuration, accounts and backdate authority.',
        });
      }
      throw new ServiceUnavailableException(
        'Payroll could not confirm the result. Refresh the payroll record before trying again.',
      );
    }
  }
}
