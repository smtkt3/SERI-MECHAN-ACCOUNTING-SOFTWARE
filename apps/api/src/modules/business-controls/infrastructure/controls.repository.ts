import { Injectable } from '@nestjs/common';
import {
  customerCentreSchema,
  ticketSourcingSchema,
  supplierCentreSchema,
  agentCentreSchema,
  controlResultSchema,
  type ControlArea,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import {
  controlError,
  type ControlScope,
  type ControlRequest,
  type ControlPort,
} from '../application/controls.service';
@Injectable()
export class ControlsRepository implements ControlPort {
  constructor(private readonly db: DatabaseLifecycleService) {}
  async run(s: ControlScope, area: ControlArea, input: ControlRequest) {
    try {
      return await this.db.runInTenantTransaction(
        { scopeLevel: 'company', tenantId: s.tenantId, companyId: s.companyId, actorId: s.actorId },
        async (tx) => {
          if ('sourcing' in input) {
            const [result] = await tx.$queryRaw<{ data: unknown }[]>(
              Prisma.sql`SELECT travel.ticket_sourcing(${s.subject},${input.sourcing}::uuid) AS data`,
            );
            return ticketSourcingSchema.parse(result?.data);
          }
          if ('customer' in input) {
            const [reply] = await tx.$queryRaw<{ data: unknown }[]>(
              Prisma.sql`SELECT travel.customer_centre(${s.subject},${JSON.stringify(input)}::jsonb) AS data`,
            );
            return customerCentreSchema.parse(reply?.data);
          }
          if ('supplier' in input) {
            const [reply] = await tx.$queryRaw<{ data: unknown }[]>(
              input.action === 'list' && input.supplier !== 'directory'
                ? Prisma.sql`SELECT travel.supplier_distribution(${s.subject},${input.supplier}::uuid) AS data`
                : Prisma.sql`SELECT travel.supplier_centre(${s.subject},${JSON.stringify(input)}::jsonb) AS data`,
            );
            return input.action === 'list'
              ? supplierCentreSchema.parse(reply?.data)
              : { saved: true };
          }
          if ('agent' in input) {
            const [answer] = await tx.$queryRaw<{ data: unknown }[]>(
              Prisma.sql`SELECT travel.agent_centre(${s.subject},${JSON.stringify(input)}::jsonb) AS data`,
            );
            return input.action === 'list'
              ? agentCentreSchema.parse(answer?.data)
              : { saved: true };
          }
          const [row] = await tx.$queryRaw<{ data: unknown }[]>(
            Prisma.sql`SELECT business.control_access(${s.subject},${area},${JSON.stringify(input)}::jsonb) AS data`,
          );
          return input.action === 'list' ? controlResultSchema.parse(row?.data) : { saved: true };
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message.includes('CONTROL_DENIED'))
        throw controlError('Company permission or independent review required.', 403);
      if (message.includes('CONTROL_CHANGED'))
        throw controlError('The source changed. Refresh before trying again.');
      if (message.includes('CONTROL_INPUT'))
        throw controlError('Check the date, amount, staff and required reason.', 422);
      if (message.includes('CONTROL_LINE'))
        throw controlError(
          'Choose an unlinked posted income or expense line with a matching amount direction.',
          422,
        );
      throw error;
    }
  }
}
