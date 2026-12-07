import { Injectable } from '@nestjs/common';
import { Prisma } from '@erp/database';
import {
  exceptionDetailSchema,
  exceptionPageSchema,
  exceptionPolicySchema,
  exceptionRowSchema,
  exceptionScanResultSchema,
  exceptionSummarySchema,
  type ExceptionAction,
  type ExceptionListQuery,
  type ExceptionPolicyUpdate,
} from '@erp/contracts';
import { z } from 'zod';
import { ApiConfigService } from '../../../config/api-config.service';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import type { ExceptionPort } from '../application/exception.port';
import { exceptionProviderScope } from './exception-provider-scope';

const problemByCode = {
  EXCEPTION_NOT_FOUND: [404, 'This exception is unavailable in the selected company.'],
  EXCEPTION_SCOPE_REQUIRED: [403, 'Choose an authorized company workspace.'],
  EXCEPTION_ACCESS_DENIED: [403, 'The requested exception operation is restricted.'],
  EXCEPTION_MFA_REQUIRED: [403, 'Verify MFA before changing assignment, verification or policy.'],
  EXCEPTION_VERSION_CHANGED: [
    409,
    'The exception changed. Open its latest version before editing.',
  ],
  EXCEPTION_INVALID_TRANSITION: [409, 'The case no longer allows that task action.'],
  EXCEPTION_SOURCE_ACTIVE: [409, 'The authoritative source condition is still active.'],
  EXCEPTION_RISK_CHANGED: [
    409,
    'The authoritative source changed. Review the updated case before deciding again.',
  ],
  EXCEPTION_RISK_UNAVAILABLE: [
    409,
    'The authoritative source could not be verified. Refresh it before deciding again.',
  ],
  EXCEPTION_RISK_REASON_REQUIRED: [422, 'Explain why this risk can be accepted.'],
  EXCEPTION_ASSIGNEE_INELIGIBLE: [
    422,
    'Choose an employee with company membership and source access.',
  ],
  EXCEPTION_DEADLINE_INVALID: [422, 'Choose a deadline within the next 365 days.'],
  EXCEPTION_SNOOZE_INVALID: [422, 'Choose a future snooze expiry within 90 days.'],
  EXCEPTION_REASON_REQUIRED: [422, 'Enter a reason for this task action.'],
} as const;

function problem(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return error;
  const details = error.meta as
    | {
        message?: string;
        driverAdapterError?: { cause?: { originalMessage?: string } };
      }
    | undefined;
  const message =
    details?.driverAdapterError?.cause?.originalMessage ?? details?.message ?? error.message;
  for (const code of Object.keys(problemByCode) as (keyof typeof problemByCode)[]) {
    if (message.includes(code)) {
      const [statusCode, description] = problemByCode[code];
      return new DomainRuleViolationError({ statusCode, code, message: description });
    }
  }
  return error;
}

@Injectable()
export class PostgresExceptionRepository implements ExceptionPort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly config: ApiConfigService,
  ) {}

  async page(ctx: AuthenticatedRequestContext, query: ExceptionListQuery) {
    return exceptionPageSchema.parse(
      await this.call(
        ctx,
        Prisma.sql`business.exception_page(
      ${ctx.externalSubject}, ${JSON.stringify(query)}::jsonb)`,
      ),
    );
  }

  async summary(ctx: AuthenticatedRequestContext) {
    return exceptionSummarySchema.parse(
      await this.call(ctx, Prisma.sql`business.exception_summary(${ctx.externalSubject})`),
    );
  }

  async detail(ctx: AuthenticatedRequestContext, id: string) {
    return exceptionDetailSchema.parse(
      await this.call(
        ctx,
        Prisma.sql`business.exception_detail(
      ${ctx.externalSubject}, ${id}::uuid)`,
      ),
    );
  }

  async exportRows(ctx: AuthenticatedRequestContext, query: ExceptionListQuery) {
    return z.array(exceptionRowSchema).parse(
      await this.call(
        ctx,
        Prisma.sql`business.exception_export(
      ${ctx.externalSubject}, ${JSON.stringify(query)}::jsonb)`,
      ),
    );
  }

  async edit(ctx: AuthenticatedRequestContext, id: string, action: ExceptionAction) {
    const result = await this.call(
      ctx,
      Prisma.sql`business.exception_edit(
      ${ctx.externalSubject}, ${id}::uuid, ${JSON.stringify(action)}::jsonb, ${ctx.mfaLevel})`,
    );
    // The database has committed the refreshed evidence before reporting the conflict.
    const conflict = z
      .strictObject({
        problem: z.enum(['EXCEPTION_RISK_CHANGED', 'EXCEPTION_RISK_UNAVAILABLE']),
      })
      .safeParse(result);
    if (conflict.success) {
      const code = conflict.data.problem;
      const [statusCode, message] = problemByCode[code];
      throw new DomainRuleViolationError({ statusCode, code, message });
    }
    return exceptionDetailSchema.parse(result);
  }

  async scan(ctx: AuthenticatedRequestContext) {
    return exceptionScanResultSchema.parse(
      await this.call(ctx, Prisma.sql`business.exception_scan(${ctx.externalSubject})`),
    );
  }

  async policy(ctx: AuthenticatedRequestContext, update?: ExceptionPolicyUpdate) {
    const payload = update === undefined ? null : JSON.stringify(update);
    return exceptionPolicySchema.parse(
      await this.call(
        ctx,
        Prisma.sql`business.exception_policy(
      ${ctx.externalSubject}, ${payload}::jsonb, ${ctx.mfaLevel})`,
      ),
    );
  }

  private async call(ctx: AuthenticatedRequestContext, routine: Prisma.Sql) {
    const scope = JSON.stringify(exceptionProviderScope(this.config.raw));
    try {
      return await this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.exception_provider_scope',${scope},true)`;
        const [row] = await tx.$queryRaw<{ result: unknown }[]>(
          Prisma.sql`SELECT ${routine} AS result`,
        );
        return row?.result;
      });
    } catch (error) {
      throw problem(error);
    }
  }
}
