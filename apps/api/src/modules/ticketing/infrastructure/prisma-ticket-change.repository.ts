import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import { TicketChangeInputSchema, type TicketChangeRequest } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../accounting';
import type {
  StoredTicketChange,
  TicketChangeRepository,
} from '../application/ticket-change.service';

@Injectable()
export class PrismaTicketChangeRepository implements TicketChangeRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  list(scope: ResolvedCompanyAccountingContext, saleId: string): Promise<StoredTicketChange[]> {
    const { actorUserId, tenantId, companyId } = scope;
    return this.db.runInTenantTransaction(
      { tenantId, companyId, actorId: actorUserId, scopeLevel: 'company' },
      async (tx) => {
        const rows = await tx.ticketChangeDraft.findMany({
          where: { tenantId, companyId, saleId },
          orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
          take: 100,
        });
        return rows.map((row) => ({
          id: row.id,
          recordedAt: row.recordedAt,
          details: TicketChangeInputSchema.parse(row.details),
        }));
      },
    );
  }

  save(
    scope: ResolvedCompanyAccountingContext,
    saleId: string,
    request: TicketChangeRequest,
  ): Promise<StoredTicketChange> {
    const { actorUserId, tenantId, companyId } = scope;
    const where = { tenantId, companyId, saleId, operationId: request.operationId };
    return this.db.runInTenantTransaction(
      { tenantId, companyId, actorId: actorUserId, scopeLevel: 'company' },
      async (tx) => {
        await tx.ticketChangeDraft.createMany({
          data: { ...where, preparedBy: actorUserId, details: request.change },
          skipDuplicates: true,
        });
        const row = await tx.ticketChangeDraft.findUniqueOrThrow({
          where: { tenantId_companyId_saleId_operationId: where },
        });
        const details = TicketChangeInputSchema.parse(row.details);
        if (row.preparedBy !== actorUserId || !isDeepStrictEqual(details, request.change)) {
          throw new DomainRuleViolationError({
            code: 'TICKET_CHANGE_REVISION_CONFLICT',
            statusCode: 409,
            message: 'This draft request already belongs to another set of details.',
          });
        }
        return { id: row.id, recordedAt: row.recordedAt, details };
      },
    );
  }
}
