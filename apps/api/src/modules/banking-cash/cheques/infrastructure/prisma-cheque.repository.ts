import { Injectable } from '@nestjs/common';
import {
  chequeRecordSchema,
  chequeRegisterSchema,
  type ChequeRegisterQuery,
  type RecordCheque,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ChequeRepository, ChequeScope } from '../application/cheque.service';

const failures = {
  CHEQUE_STATE: [
    409,
    'This action is unavailable for the current cheque status. Refresh the register.',
  ],
  CHEQUE_JOURNAL: [
    422,
    'Choose a matching posted bank journal for this cheque, or its posted reversal for a bounce.',
  ],
  INSUFFICIENT_PERMISSIONS: [403, 'Your role cannot record this cheque entry.'],
  CHEQUE_FISCAL_YEAR: [422, 'Select a fiscal year that covers the entry date.'],
  CHEQUE_ACCOUNT: [422, 'Choose eligible and distinct posting accounts in the company currency.'],
  CHEQUE_DATE: [422, 'The deposit date must be on or after the receipt and cheque dates.'],
  CHEQUE_SOURCE: [404, 'The original cheque receipt is unavailable in this company.'],
  CHEQUE_ALREADY_DEPOSITED: [409, 'This received cheque already has a deposit.'],
  CHEQUE_DUPLICATE: [409, 'A matching cheque is already recorded. Check the data list.'],
  CHEQUE_OPERATION_CONFLICT: [409, 'This save reference was already used for another entry.'],
  INVALID_TRANSACTION_CURRENCY_PRECISION: [
    422,
    'Enter a positive amount in the company currency precision.',
  ],
} as const;

function chequeProblem(code: keyof typeof failures) {
  const [statusCode, message] = failures[code];
  return new DomainRuleViolationError({
    statusCode,
    message,
    code,
    slug: code.toLowerCase().replaceAll('_', '-'),
  });
}

@Injectable()
export class PrismaChequeRepository implements ChequeRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async register(scope: ChequeScope, query: ChequeRegisterQuery) {
    return chequeRegisterSchema.parse(await this.execute(scope, 'search', query));
  }

  async record(scope: ChequeScope, input: RecordCheque) {
    return chequeRecordSchema.parse(await this.execute(scope, 'record', input));
  }

  private async execute(scope: ChequeScope, mode: 'search' | 'record', payload: object) {
    const [row] = await this.db
      .runInTenantTransaction(
        {
          scopeLevel: 'company',
          tenantId: scope.tenantId,
          companyId: scope.companyId,
          actorId: scope.actorId,
        },
        (tx) =>
          tx.$queryRaw<{ data: unknown }[]>(Prisma.sql`
          SELECT finance.cheque_register(${scope.subject}, ${scope.correlationId},
            ${mode}, ${JSON.stringify(payload)}::jsonb) AS data
        `),
        { isolationLevel: 'ReadCommitted' },
      )
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.includes('CHEQUE_FISCAL_YEAR')) {
          throw chequeProblem('CHEQUE_FISCAL_YEAR');
        }
        throw error;
      });
    const error = z
      .object({ error: z.enum(Object.keys(failures) as (keyof typeof failures)[]) })
      .safeParse(row?.data);
    if (error.success) throw chequeProblem(error.data.error);
    return row?.data;
  }
}
