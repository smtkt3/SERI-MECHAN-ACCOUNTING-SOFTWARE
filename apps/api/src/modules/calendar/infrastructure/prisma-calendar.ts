import { Injectable } from '@nestjs/common';
import {
  calendarListSchema,
  calendarAccountsSchema,
  calendarVersionSchema,
  type CalendarAccountsQuery,
  calendarClaimSchema,
  type CalendarQuery,
  type CalendarSave,
  type CalendarFinish,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import type { CalendarRepository, CalendarScope } from '../application/calendar.service';

const issues = {
  CALENDAR_SCOPE: [403, 'Select an authorised company to open Calendar.'],
  CALENDAR_ASSIGNEE: [422, 'Choose an active staff member with an email address for the reminder.'],
  CALENDAR_ACCOUNT: [422, 'Choose an active payable account from this company.'],
  CALENDAR_BILL: [422, 'Choose an outstanding supplier bill from this company.'],
  CALENDAR_CHANGED: [409, 'This entry changed or a reminder is being sent. Refresh and try again.'],
  CALENDAR_REMINDER_DAYS: [
    422,
    'Select reminder days from 1, 2, 3 and 7 days before the due date.',
  ],
} as const;
const issue = z.object({
  error: z.enum([
    'CALENDAR_SCOPE',
    'CALENDAR_ASSIGNEE',
    'CALENDAR_ACCOUNT',
    'CALENDAR_BILL',
    'CALENDAR_CHANGED',
    'CALENDAR_REMINDER_DAYS',
  ]),
});

@Injectable()
export class PrismaCalendar implements CalendarRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async list(scope: CalendarScope, query: CalendarQuery) {
    return calendarListSchema.parse(await this.call(scope, 'list', query));
  }
  async accounts(scope: CalendarScope, query: CalendarAccountsQuery) {
    return calendarAccountsSchema.parse(await this.call(scope, 'accounts', query));
  }
  async version(scope: CalendarScope) {
    return calendarVersionSchema.parse(await this.call(scope, 'version', {}));
  }
  async save(scope: CalendarScope, input: CalendarSave) {
    return z.object({ id: z.uuid() }).parse(await this.call(scope, 'save', input));
  }
  async claim(scope: CalendarScope) {
    return this.call(scope, 'claim', {});
  }
  async finish(scope: CalendarScope, input: CalendarFinish) {
    return z.object({ updated: z.boolean() }).parse(await this.call(scope, 'finish', input));
  }

  private async call(scope: CalendarScope, action: string, payload: object) {
    // Bind the time zone to the same company and transaction that leases the reminder.
    const zone =
      action === 'claim'
        ? Prisma.sql`, (SELECT timezone FROM platform.companies
          WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${scope.companyId}::uuid
            AND status = 'active') AS timezone`
        : Prisma.empty;
    const data = await this.db.runInTenantTransaction(
      {
        scopeLevel: 'company',
        tenantId: scope.tenantId,
        companyId: scope.companyId,
        actorId: scope.actorId,
      },
      async (tx) => {
        const [row] = await tx.$queryRaw<{ data: unknown; timezone?: string | null }[]>(
          Prisma.sql`SELECT business.calendar_access(
            ${scope.subject},${action},${JSON.stringify(payload)}::jsonb) AS data${zone}`,
        );
        if (action !== 'claim' || issue.safeParse(row?.data).success) return row?.data;
        // An invalid claim must roll back the lease, not leave a pending delivery.
        return calendarClaimSchema.parse(
          row?.data && typeof row.data === 'object'
            ? { ...row.data, timezone: row.timezone }
            : row?.data,
        );
      },
      { isolationLevel: 'ReadCommitted' },
    );
    const parsed = issue.safeParse(data);
    if (parsed.success) {
      const code = parsed.data.error;
      const [statusCode, message] = issues[code];
      throw new DomainRuleViolationError({
        code,
        statusCode,
        message,
        slug: code.toLowerCase().replaceAll('_', '-'),
      });
    }
    return data;
  }
}
