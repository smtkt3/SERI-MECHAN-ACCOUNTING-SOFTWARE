import { Injectable } from '@nestjs/common';
import { Prisma } from '@erp/database';
import { staffChatResponseSchema, type StaffChatRequest } from '@erp/contracts';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import type { StaffChatRepository, StaffChatScope } from '../application/staff-chat.service';

@Injectable()
export class PrismaStaffChat implements StaffChatRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}
  exchange({ tenantId, companyId, actorId, subject }: StaffChatScope, input: StaffChatRequest) {
    return this.db.runInTenantTransaction(
      { scopeLevel: 'company', tenantId, companyId, actorId },
      async (tx) => {
        const [row] = await tx.$queryRaw<{ data: unknown }[]>(
          input.action === 'help'
            ? Prisma.sql`SELECT business.staff_help(${subject},${JSON.stringify(input.request)}::jsonb) AS data`
            : Prisma.sql`SELECT business.staff_chat(${subject},${JSON.stringify(input)}::jsonb) AS data`,
        );
        if (row?.data === null)
          throw new DomainRuleViolationError({
            code: 'CHAT_ACCESS',
            statusCode: 403,
            slug: 'chat-access',
            message: 'This conversation is unavailable. Refresh your staff list.',
          });
        if (row?.data === false)
          throw new DomainRuleViolationError({
            code: 'CHAT_CONFLICT',
            statusCode: 409,
            slug: 'chat-conflict',
            message: 'This message has already been sent with different details.',
          });
        return staffChatResponseSchema.parse(
          input.action === 'help'
            ? { channel: 'staff', contacts: [], messages: [], more: false, cases: row?.data }
            : row?.data,
        );
      },
      { isolationLevel: 'ReadCommitted' },
    );
  }
}
