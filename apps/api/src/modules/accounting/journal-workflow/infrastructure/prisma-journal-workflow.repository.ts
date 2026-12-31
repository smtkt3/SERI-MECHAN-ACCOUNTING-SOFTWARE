import { Injectable } from '@nestjs/common';
import { postingCommandSchema, verifyJournalEffects } from '@erp/accounting-engine';
import type {
  ContraAccount,
  DirectVoucherInput,
  DirectVoucherOptions,
  DirectVoucherResult,
  ContraAccountQuery,
  JournalApprovalContext,
  JournalReviewSnapshot,
  JournalWorkflowSummary,
  ReceiveVoucherOptions,
  ReceiveVoucherQuery,
  ReceiveVoucherRegister,
  ReceiveVoucherRow,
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

const workflowTables = Prisma.sql`
  FROM accounting.journal_workflows w JOIN accounting.journal_workflow_revisions r
    ON (r.tenant_id,r.company_id,r.workflow_id,r.revision)=(w.tenant_id,w.company_id,w.id,w.revision)
  LEFT JOIN accounting.journal_entries j
    ON (j.tenant_id,j.company_id,j.id)=(w.tenant_id,w.company_id,w.posted_journal_id)`;
const workflowWithRevision = Prisma.sql`
  SELECT w.id,w.kind,w.status,w.version,w.revision,
    w.original_journal_id AS "originalJournalId",w.posted_journal_id AS "postedJournalId",
    coalesce(r.draft->>'description',r.draft->>'reason') AS description,
    r.draft->>'accountingDate' AS "accountingDate",
    CASE WHEN r.draft->>'voucherKind'='payment' THEN (SELECT sum((x->>'amount')::numeric)::text FROM jsonb_array_elements(r.draft->'lines') x WHERE x->>'direction'='credit') END AS "paymentTotal",
    CASE WHEN r.draft->>'voucherKind'='payment' THEN (SELECT string_agg(DISTINCT x->>'payee',', ' ORDER BY x->>'payee') FROM jsonb_array_elements(r.draft->'lines') x) END AS payees,
    CASE WHEN r.draft->>'voucherKind'='payment' THEN (SELECT string_agg(a.code||' · '||a.name,', ' ORDER BY a.code)
      FROM jsonb_array_elements(r.draft->'lines') x JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(w.tenant_id,w.company_id,(x->>'accountId')::uuid) WHERE x->>'direction'='credit') END AS "fundingAccounts",
    r.draft->>'voucherKind' AS "voucherKind", j.journal_number AS "journalNumber"
  ${workflowTables}`;

function receiveScope(scope: ResolvedCompanyAccountingContext) {
  return Prisma.sql`WHERE (w.tenant_id,w.company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)
    AND accounting.journal_workflow_visible(w.id,${scope.actorSubject}) AND r.draft->>'voucherKind'='receive'`;
}

@Injectable()
export class PrismaJournalWorkflowRepository implements JournalWorkflowRepository {
  constructor(private readonly db: DatabaseLifecycleService) {}

  async receiveRegister(scope: ResolvedCompanyAccountingContext, query: ReceiveVoucherQuery) {
    const limit = query.limit ?? 25;
    const [result] = await this.scoped(scope, (tx) =>
      tx.$queryRaw<{ total: number; items: ReceiveVoucherRow[] }[]>(Prisma.sql`
        WITH filtered AS NOT MATERIALIZED (
          SELECT w.id,w.status,w.tenant_id,w.company_id,j.journal_number,r.draft,r.prepared_by_id
          ${workflowTables}
          ${receiveScope(scope)}
          ${query.from ? Prisma.sql`AND r.draft->>'accountingDate'>=${query.from}` : Prisma.empty}
          ${query.to ? Prisma.sql`AND r.draft->>'accountingDate'<=${query.to}` : Prisma.empty}
          ${query.receiveTo ? Prisma.sql`AND r.draft->'lines' @> ${JSON.stringify([{ direction: 'debit', accountId: query.receiveTo }])}::jsonb` : Prisma.empty}
          ${query.creditAccount ? Prisma.sql`AND r.draft->'lines' @> ${JSON.stringify([{ direction: 'credit', accountId: query.creditAccount }])}::jsonb` : Prisma.empty}
          ${query.preparer ? Prisma.sql`AND r.prepared_by_id=${query.preparer}::uuid` : Prisma.empty}
          ${query.cancelled ? Prisma.sql`AND (w.status='cancelled')=${query.cancelled === 'yes'}` : Prisma.empty}
          ${query.search ? Prisma.sql`AND strpos(lower(concat_ws(' ',w.id,j.journal_number,r.draft->>'description')),lower(${query.search}))>0` : Prisma.empty}
        ), page AS (
          SELECT * FROM filtered
          ${query.cursor ? Prisma.sql`WHERE id<${query.cursor}::uuid` : Prisma.empty}
          ORDER BY id DESC LIMIT ${limit + 1}
        ), rows AS (
          SELECT p.id,p.status,p.journal_number AS number,p.draft->>'accountingDate' AS date,
            p.draft->>'description' AS description, u.display_name AS preparer,
            a."debitAccount",a."creditAccounts",a.amount,a.currency
          FROM page p
          LEFT JOIN platform.users u ON u.id=p.prepared_by_id
          CROSS JOIN LATERAL (
            SELECT string_agg(DISTINCT account_label, ', ' ORDER BY account_label)
                FILTER (WHERE line->>'direction'='debit') AS "debitAccount",
              string_agg(DISTINCT account_label, ', ' ORDER BY account_label)
                FILTER (WHERE line->>'direction'='credit') AS "creditAccounts",
              (sum((line->>'amount')::numeric(20,4)) FILTER (WHERE line->>'direction'='debit'))::text AS amount,
              max(line->>'currency') AS currency
            FROM jsonb_array_elements(p.draft->'lines') AS x(line)
            LEFT JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(p.tenant_id,p.company_id,(line->>'accountId')::uuid)
            CROSS JOIN LATERAL (SELECT coalesce(a.code||' · '||a.name,line->>'accountId') AS account_label) AS label
          ) a
        )
        SELECT (SELECT count(*)::int FROM filtered) AS total,
          coalesce(jsonb_agg(to_jsonb(rows) ORDER BY id DESC),'[]') AS items FROM rows
      `),
    );
    if (!result) throw new Error('Receive voucher register returned no result.');
    return {
      items: result.items.slice(0, limit),
      total: result.total,
      nextCursor: result.items.length > limit ? (result.items[limit - 1]?.id ?? null) : null,
    } satisfies ReceiveVoucherRegister;
  }

  async receiveOptions(scope: ResolvedCompanyAccountingContext) {
    const [result] = await this.scoped(scope, (tx) =>
      tx.$queryRaw<ReceiveVoucherOptions[]>(Prisma.sql`
        WITH receipts AS (
          SELECT r.draft,r.prepared_by_id ${workflowTables} ${receiveScope(scope)}
        ), accounts AS (
          SELECT DISTINCT line->>'direction' AS side,a.id,a.code,a.name
          FROM receipts CROSS JOIN LATERAL jsonb_array_elements(draft->'lines') AS x(line)
          JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=
            (${scope.tenantId}::uuid,${scope.companyId}::uuid,(line->>'accountId')::uuid)
        ), preparers AS (
          SELECT DISTINCT u.id,u.display_name AS name FROM receipts
          JOIN platform.users u ON u.id=prepared_by_id
        )
        SELECT EXISTS (SELECT 1 FROM config.split_receipt_companies
          WHERE (tenant_id,company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)) AS "splitAllowed",
          coalesce((SELECT jsonb_agg(to_jsonb(a)-'side' ORDER BY code,id)
            FROM accounts a WHERE side='debit'),'[]') AS "debitAccounts",
          coalesce((SELECT jsonb_agg(to_jsonb(a)-'side' ORDER BY code,id)
            FROM accounts a WHERE side='credit'),'[]') AS "creditAccounts",
          coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY name,id) FROM preparers p),'[]') AS preparers
      `),
    );
    if (!result) throw new Error('Receive voucher filter options returned no result.');
    return result;
  }

  async contraAccounts(scope: ResolvedCompanyAccountingContext, query: ContraAccountQuery) {
    const search = query.search?.replace(/[\\%_]/g, '\\$&');
    const items = await this.scoped(scope, (tx) =>
      tx.$queryRaw<ContraAccount[]>(Prisma.sql`
        SELECT a.id,a.code,a.name FROM accounting.accounts a
        JOIN platform.companies c ON (c.tenant_id,c.id)=(a.tenant_id,a.company_id)
        WHERE a.tenant_id=${scope.tenantId}::uuid AND a.company_id=${scope.companyId}::uuid
        AND accounting.contra_account_eligible(a,c.base_currency)
        ${search ? Prisma.sql`AND (a.code ILIKE ${'%' + search + '%'} OR a.name ILIKE ${'%' + search + '%'})` : Prisma.empty}
        ORDER BY a.code,a.id LIMIT 50
      `),
    );
    return { items };
  }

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
        Prisma.sql`${workflowWithRevision}
        WHERE w.tenant_id=${scope.tenantId}::uuid AND w.company_id=${scope.companyId}::uuid
        AND accounting.journal_workflow_visible(w.id,${scope.actorSubject})
        ${page.cursor ? Prisma.sql`AND w.id < ${page.cursor}::uuid` : Prisma.empty}
        ${page.voucherKind === 'payment' && page.paymentSearch ? Prisma.sql`AND (strpos(lower(concat_ws(' ',j.journal_number,r.draft->>'description',r.draft->>'accountingDate')),lower(${page.paymentSearch}))>0 OR EXISTS (SELECT FROM jsonb_array_elements(r.draft->'lines') x WHERE strpos(lower(concat_ws(' ',x->>'payee',x->>'description')),lower(${page.paymentSearch}))>0))` : Prisma.empty}
        ${page.status ? Prisma.sql`AND w.status = ${page.status}` : Prisma.empty}
        ${page.voucherKind ? Prisma.sql`AND coalesce(r.draft->>'voucherKind','journal') = ${page.voucherKind}` : Prisma.empty}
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
        Prisma.sql`${workflowWithRevision}
        WHERE (w.tenant_id,w.company_id,w.id)=(${scope.tenantId}::uuid, ${scope.companyId}::uuid,${id}::uuid) AND accounting.journal_workflow_visible(w.id,${scope.actorSubject})`,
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
        WHERE (tenant_id,company_id,workflow_id,revision)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid,${revision}) AND accounting.journal_workflow_visible(${id}::uuid,${scope.actorSubject})`,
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
        WHERE (s.tenant_id,s.company_id,s.workflow_id,s.id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid,${reviewId}::uuid) AND accounting.journal_workflow_visible(${id}::uuid,${scope.actorSubject})`,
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
        WHERE accounting.journal_workflow_visible(${id}::uuid,${scope.actorSubject}) AND (tenant_id,company_id,workflow_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid)
        ${page.cursor ? Prisma.sql`AND id > ${page.cursor}::uuid` : Prisma.empty}
        ORDER BY id LIMIT ${limit + 1}`,
      ),
    );
    return {
      items: rows.slice(0, limit),
      nextCursor: rows.length > limit ? (rows[limit - 1]?.id ?? null) : null,
    };
  }

  async directOptions(scope: ResolvedCompanyAccountingContext) {
    const [row] = await this.scoped(scope, (tx) =>
      tx.$queryRaw<{ value: DirectVoucherOptions }[]>(Prisma.sql`
        SELECT CASE WHEN finance.payment_approval_active() AND NOT (value ? 'approvalKinds')
          THEN jsonb_set(value,'{kinds}',(SELECT coalesce(jsonb_agg(kind),'[]'::jsonb)
            FROM jsonb_array_elements_text(value->'kinds') kind WHERE kind IN ('receive','receipt')))
            || jsonb_build_object('approvalKinds',(SELECT coalesce(jsonb_agg(kind),'[]'::jsonb)
            FROM jsonb_array_elements_text(value->'kinds') kind WHERE kind NOT IN ('receive','receipt')))
          ELSE value END || jsonb_build_object('splitPayments', EXISTS (SELECT FROM config.split_payment_companies WHERE (tenant_id,company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid))) AS value
        FROM (SELECT accounting.direct_voucher_options(${scope.actorSubject}) AS value) options`),
    );
    return row?.value ?? { kinds: [] };
  }

  async postConfirmed(scope: ResolvedCompanyAccountingContext, input: DirectVoucherInput) {
    const run = () => this.submit(scope, input);
    // A status check must not overtake a still-queued submission.
    return this.db.vouchers.run(scope.tenantId + '/' + scope.companyId, run);
  }

  private async submit(scope: ResolvedCompanyAccountingContext, input: DirectVoucherInput) {
    try {
      return await this.scoped(scope, async (tx) => {
        const [row] = await tx.$queryRaw<
          {
            value: {
              result: DirectVoucherResult;
              command: unknown;
              receipt: NonNullable<WorkflowTransition['receipt']>;
            };
          }[]
        >(Prisma.sql`
          SELECT accounting.submit_confirmed_voucher(
            ${scope.actorSubject}, ${scope.mfaLevel}, ${scope.correlationId}, ${JSON.stringify(input)}::jsonb
          ) AS value`);
        if (!row?.value) throw new Error('Missing voucher posting receipt');
        verifyJournalEffects(postingCommandSchema.parse(row.value.command), row.value.receipt);
        return row.value.result;
      });
    } catch (error) {
      throw translatePostingFailure(error);
    }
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
