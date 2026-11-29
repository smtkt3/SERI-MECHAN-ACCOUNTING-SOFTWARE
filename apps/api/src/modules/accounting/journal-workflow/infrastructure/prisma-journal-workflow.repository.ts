import { Injectable } from '@nestjs/common';
import { postingCommandSchema, verifyJournalEffects } from '@erp/accounting-engine';
import type {
  JournalApprovalContext,
  JournalReviewSnapshot,
  JournalWorkflowSummary,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import { translatePostingFailure } from '../../journal-posting/infrastructure/prisma-journal-posting.repository';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import type {
  JournalWorkflowRepository,
  WorkflowAction,
  WorkflowHistoryEvent,
  WorkflowPageQuery,
  WorkflowRevision,
  WorkflowTransition,
} from '../application/journal-workflow.port';

const summaryFields = Prisma.sql`id, kind, status, version, revision,
  original_journal_id AS "originalJournalId", posted_journal_id AS "postedJournalId"`;

@Injectable()
export class PrismaJournalWorkflowRepository implements JournalWorkflowRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async approvalContext(scope: ResolvedCompanyAccountingContext, id: string) {
    try {
      const [row] = await this.scoped(scope, (tx) =>
        tx.$queryRaw<{ result: JournalApprovalContext | null }[]>(
          Prisma.sql`SELECT accounting.journal_approval_context(${scope.actorSubject},${id}::uuid) AS result`,
        ),
      );
      return row?.result ?? null;
    } catch (error) {
      throw translatePostingFailure(error);
    }
  }

  async mutate(
    scope: ResolvedCompanyAccountingContext,
    action: WorkflowAction,
    id: string | null,
    input: object,
  ) {
    try {
      return await this.scoped(scope, async (tx) => {
        const [row] = await tx.$queryRaw<{ value: WorkflowTransition }[]>(
          Prisma.sql`SELECT accounting.manage_journal_workflow(
            ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId},
            ${action}, ${id}::uuid, ${JSON.stringify(input)}::jsonb
          ) AS value`,
        );
        if (!row) throw new Error('Journal workflow returned no outcome.');
        if (row.value.receipt)
          verifyJournalEffects(postingCommandSchema.parse(row.value.command), row.value.receipt);
        return row.value;
      });
    } catch (error) {
      throw translatePostingFailure(error);
    }
  }

  async list(scope: ResolvedCompanyAccountingContext, page: WorkflowPageQuery) {
    const limit = page.limit ?? 30;
    const rows = await this.scoped(scope, (tx) =>
      tx.$queryRaw<JournalWorkflowSummary[]>(
        Prisma.sql`SELECT w.id,w.kind,w.status,w.version,w.revision,
          w.original_journal_id AS "originalJournalId",w.posted_journal_id AS "postedJournalId",
          coalesce(r.draft->>'description',r.draft->>'reason') AS description,
          r.draft->>'accountingDate' AS "accountingDate"
        FROM accounting.journal_workflows w JOIN accounting.journal_workflow_revisions r
        ON (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(w.tenant_id,w.company_id,w.id,w.revision)
        WHERE w.tenant_id=${scope.tenantId}::uuid AND w.company_id=${scope.companyId}::uuid
        ${page.cursor ? Prisma.sql`AND w.id < ${page.cursor}::uuid` : Prisma.empty}
        ${page.status ? Prisma.sql`AND w.status = ${page.status}` : Prisma.empty}
        ORDER BY w.id DESC LIMIT ${limit + 1}`,
      ),
    );
    return {
      items: rows.slice(0, limit),
      nextCursor: rows.length > limit ? (rows[limit - 1]?.id ?? null) : null,
    };
  }

  async find(scope: ResolvedCompanyAccountingContext, id: string) {
    const [row] = await this.scoped(scope, (tx) =>
      tx.$queryRaw<JournalWorkflowSummary[]>(
        Prisma.sql`SELECT ${summaryFields} FROM accounting.journal_workflows
        WHERE (tenant_id,company_id,id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid)`,
      ),
    );
    return row ?? null;
  }

  async revision(scope: ResolvedCompanyAccountingContext, id: string, revision: number) {
    const [row] = await this.scoped(scope, (tx) =>
      tx.$queryRaw<WorkflowRevision[]>(
        Prisma.sql`SELECT revision, draft, prepared_by_id AS "preparedById",
          to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
        FROM accounting.journal_workflow_revisions
        WHERE (tenant_id,company_id,workflow_id,revision)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid,${revision})`,
      ),
    );
    return row ?? null;
  }

  async review(scope: ResolvedCompanyAccountingContext, id: string, reviewId: string) {
    const [row] = await this.scoped(scope, (tx) =>
      tx.$queryRaw<JournalReviewSnapshot[]>(
        Prisma.sql`SELECT s.id, s.revision, s.workflow_version AS "workflowVersion", v.draft, s.digest,
          s.request_hash AS "requestHash", s.effect_hash AS "effectHash", s.effect, s.issues
        FROM accounting.journal_workflow_reviews s JOIN accounting.journal_workflow_revisions v
        ON (v.tenant_id,v.company_id,v.workflow_id,v.revision)=(s.tenant_id,s.company_id,s.workflow_id,s.revision)
        WHERE (s.tenant_id,s.company_id,s.workflow_id,s.id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid,${reviewId}::uuid)`,
      ),
    );
    return row ?? null;
  }

  async history(scope: ResolvedCompanyAccountingContext, id: string, page: WorkflowPageQuery) {
    const limit = page.limit ?? 30;
    const rows = await this.scoped(scope, (tx) =>
      tx.$queryRaw<WorkflowHistoryEvent[]>(
        Prisma.sql`SELECT id, revision, version, action, reason, actor_id AS "actorId",
          correlation_id AS "correlationId", review_id AS "reviewId",
          to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt"
        FROM audit.journal_workflow_events
        WHERE (tenant_id,company_id,workflow_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid)
        ${page.cursor ? Prisma.sql`AND id > ${page.cursor}::uuid` : Prisma.empty}
        ORDER BY id LIMIT ${limit + 1}`,
      ),
    );
    return {
      items: rows.slice(0, limit),
      nextCursor: rows.length > limit ? (rows[limit - 1]?.id ?? null) : null,
    };
  }

  private scoped<T>(
    scope: ResolvedCompanyAccountingContext,
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return this.db.runInTenantTransaction(
      {
        tenantId: scope.tenantId,
        companyId: scope.companyId,
        actorId: scope.actorUserId,
        scopeLevel: 'company',
      },
      callback,
      { isolationLevel: 'ReadCommitted' },
    );
  }
}
