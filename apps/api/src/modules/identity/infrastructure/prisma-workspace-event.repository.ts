import { Injectable } from '@nestjs/common';
import {
  workspaceWorkflowSchema,
  type WorkspaceEvent,
  type WorkspaceEventFields,
  type WorkspaceEventQuery,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { SecurityAuditWriterService } from '../../../core/security/security-audit-writer.service';
import type {
  WorkspaceEventCompany,
  WorkspaceEventPort,
} from '../application/workspace-event.service';

function eventDto(row: {
  id: string;
  name: string;
  workflow: string | null;
  version: number;
}): WorkspaceEvent {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    workflow: workspaceWorkflowSchema.nullable().parse(row.workflow),
  };
}

@Injectable()
export class PrismaWorkspaceEventRepository implements WorkspaceEventPort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly audit: SecurityAuditWriterService,
  ) {}

  async list(company: WorkspaceEventCompany, query: WorkspaceEventQuery) {
    const { tenantId, companyId, actorId } = company;
    const { page, limit, search, linked } = query;
    return this.db.runInTenantTransaction(
      { tenantId, companyId, actorId, scopeLevel: 'company' },
      async (tx) => {
        const where: Prisma.WorkspaceEventWhereInput = {
          tenantId,
          companyId,
          ...(linked && { workflow: linked === 'true' ? { not: null } : null }),
          ...(search && { name: { contains: search, mode: 'insensitive' } }),
        };
        const rows = await tx.workspaceEvent.findMany({
          where,
          orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
        });
        const total = await tx.workspaceEvent.count({ where });
        return {
          items: rows.map(eventDto),
          pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async save(
    company: WorkspaceEventCompany,
    input: WorkspaceEventFields,
    edit?: { id: string; version: number },
  ) {
    const { tenantId, companyId, actorId, subject, correlationId } = company;
    const scope = { tenantId, companyId };
    try {
      return await this.db.runInTenantTransaction(
        { ...scope, actorId, scopeLevel: 'company' },
        async (tx) => {
          const [normalized] = await tx.$queryRaw<{ nameKey: string }[]>(
            Prisma.sql`SELECT lower(${input.name}::text) AS "nameKey"`,
          );
          if (!normalized) throw new Error('The database did not normalise the event name.');
          const data = { ...input, nameKey: normalized.nameKey };
          const select = { id: true, name: true, version: true, workflow: true } as const;
          const before =
            edit &&
            (await tx.workspaceEvent.findFirst({ where: { ...scope, id: edit.id }, select }));
          if (edit && !before) {
            throw new DomainRuleViolationError({
              statusCode: 404,
              code: 'RESOURCE_NOT_FOUND',
              slug: 'workspace-event-not-found',
              message: 'This workspace event is unavailable in the selected company.',
            });
          }
          const row = edit
            ? await tx.workspaceEvent
                .updateManyAndReturn({
                  where: { ...scope, id: edit.id, version: edit.version },
                  data: { ...data, version: { increment: 1 } },
                  select,
                })
                .then(([saved]) => saved)
            : await tx.workspaceEvent.create({ data: { ...data, ...scope }, select });
          if (!row) {
            throw new DomainRuleViolationError({
              statusCode: 409,
              code: 'WORKSPACE_EVENT_CHANGED',
              slug: 'workspace-event-changed',
              message: 'This event changed. Open the latest version before saving.',
            });
          }
          const result = eventDto(row);
          await this.audit.recordInTransaction(tx, {
            ...scope,
            actorUserId: actorId,
            actorSubject: subject,
            correlationId,
            targetType: 'workspace_event',
            targetId: result.id,
            action: before ? 'workspace_event.updated' : 'workspace_event.created',
            outcome: 'success',
            metadata: { before: before ?? null, after: result },
          });
          return result;
        },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new DomainRuleViolationError({
          statusCode: 409,
          code: 'WORKSPACE_EVENT_EXISTS',
          slug: 'workspace-event-exists',
          message: 'This event name or workflow already exists in the company.',
        });
      }
      throw error;
    }
  }
}
