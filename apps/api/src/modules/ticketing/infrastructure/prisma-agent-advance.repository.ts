import { Injectable } from '@nestjs/common';
import type { AgentAdvanceCommand, AgentAdvanceDraft } from '@erp/contracts';
import type { Prisma } from '@erp/database';
import { decimalsEqual, parseFinancialDecimal } from '@erp/financial-math';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../accounting';
import type { AgentAdvanceRepository } from '../application/agent-advance.service';

function view(row: Prisma.AgentAdvanceDraftGetPayload<object>): AgentAdvanceDraft {
  return {
    id: row.id,
    currency: row.currency,
    amount: parseFinancialDecimal(row.cash.toFixed(4)).plus(row.bank.toFixed(4)).toFixed(4),
    advance: {
      cash: row.cash.toFixed(4),
      bank: row.bank.toFixed(4),
      date: row.paymentDate.toISOString().slice(0, 10),
      reference: row.reference,
    },
  };
}

@Injectable()
export class PrismaAgentAdvanceRepository implements AgentAdvanceRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  list(scope: ResolvedCompanyAccountingContext, agentId: string) {
    const { tenantId, companyId, actorUserId } = scope;
    return this.db.runInTenantTransaction(
      { tenantId, companyId, actorId: actorUserId, scopeLevel: 'company' },
      async (tx) =>
        (
          await tx.agentAdvanceDraft.findMany({
            where: { tenantId, companyId, agentId },
            take: 100,
            orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
          })
        ).map(view),
    );
  }

  save(
    scope: ResolvedCompanyAccountingContext,
    agentId: string,
    currency: string,
    command: AgentAdvanceCommand,
  ) {
    const { tenantId, companyId, actorUserId } = scope;
    const { advance, operationId } = command;
    const where = { tenantId, companyId, agentId, operationId };
    return this.db.runInTenantTransaction(
      { tenantId, companyId, actorId: actorUserId, scopeLevel: 'company' },
      async (tx) => {
        await tx.agentAdvanceDraft.createMany({
          data: {
            ...where,
            preparedBy: actorUserId,
            currency,
            paymentDate: new Date(advance.date),
            cash: advance.cash,
            bank: advance.bank,
            reference: advance.reference,
          },
          skipDuplicates: true,
        });
        const row = await tx.agentAdvanceDraft.findUniqueOrThrow({
          where: { tenantId_companyId_agentId_operationId: where },
        });
        const result = view(row);
        if (
          row.preparedBy !== actorUserId ||
          row.currency !== currency ||
          result.advance.date !== advance.date ||
          row.reference !== advance.reference ||
          !decimalsEqual(result.advance.cash, advance.cash) ||
          !decimalsEqual(result.advance.bank, advance.bank)
        ) {
          throw new DomainRuleViolationError({
            code: 'ADVANCE_DRAFT_CONFLICT',
            statusCode: 409,
            message: 'This draft request has already been used for different advance details.',
          });
        }
        return result;
      },
    );
  }
}
