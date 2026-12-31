import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  AccountLedgerQuery,
  FinancialStatementsQuery,
  FinancialStatementsReport,
  LedgerAccount,
  LedgerDateRange,
  LedgerManagementQuery,
  LedgerManagementReport,
  LedgerMovement,
  LedgerTotals,
  PostedJournal,
  PostedJournalLine,
  ReportContext,
  TrialBalanceAmounts,
  TrialBalanceRow,
  TrialBalanceQuery,
  TrialBalanceReport,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { z } from 'zod';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import type { GeneralLedgerRepository } from '../application/general-ledger.port';
import { transactionKind } from './transaction-kind.sql';
import { managementQuery } from './management-report.sql';
import { financialStatementsQuery } from './financial-statements.sql';
import { accountGroupBreakdown } from './account-group-breakdown.sql';

const header = Prisma.sql`j.id, j.journal_number AS "journalNumber",
  to_char(j.accounting_date,'YYYY-MM-DD') AS "accountingDate", to_char(j.business_date,'YYYY-MM-DD') AS "businessDate",
  j.description, j.base_currency AS "baseCurrency", j.branch_id AS "branchId", j.reverses_id AS "reversesId",
  j.reversal_reason AS "reversalReason", j.policy_version_id AS "policyVersionId", j.period_id AS "periodId",
  j.financial_year_id AS "financialYearId", j.posted_by_id AS "postedById",
  j.source_module AS "sourceModule", ${transactionKind} AS "transactionKind", j.source_document_type AS "sourceDocumentType", j.source_document_id AS "sourceDocumentId"`;

const detail = Prisma.sql`l.id, l.line_number AS "lineNumber", l.account_id AS "accountId",
  l.account_classification::text AS "accountClassification", l.direction::text AS direction,
  l.transaction_currency AS "transactionCurrency", l.transaction_amount::text AS "transactionAmount",
  l.base_debit::text AS "baseDebit", l.base_credit::text AS "baseCredit", l.applied_rate::text AS "appliedRate",
  l.exchange_rate_id AS "exchangeRateId", to_char(l.rate_date,'YYYY-MM-DD') AS "rateDate",
  l.rate_source AS "rateSource", l.rate_quotation::text AS "rateQuotation", l.original_line_id AS "originalLineId",
  l.branch_id AS "branchId", l.department_id AS "departmentId", l.cost_centre_id AS "costCentreId",
  l.profit_centre_id AS "profitCentreId", l.sales_channel_id AS "salesChannelId", l.product_line_id AS "productLineId",
  l.project_id AS "projectId", l.control_mapping_id AS "controlMappingId", l.control_mapping_version AS "controlMappingVersion",
  l.posting_mapping_id AS "postingMappingId", l.posting_mapping_version AS "postingMappingVersion",
  l.subledger_type AS "subledgerType", l.subledger_id AS "subledgerId", l.source_line_id AS "sourceLineId", l.description`;

const entryPosition = z.tuple([z.iso.date(), z.uuid()]);
const linePosition = z.tuple([z.iso.date(), z.uuid(), z.number().int().positive()]);
const accountPosition = z.tuple([z.uuid()]);
const reportPosition = z.tuple([z.string().max(160)]);
const positionSchema = z.object({
  version: z.string().regex(/^\d+(?:\.[0-9a-f]{32})?$/),
  key: z.unknown(),
});

function staleCursor() {
  return new DomainRuleViolationError({
    code: 'STALE_LEDGER_CURSOR',
    slug: 'stale-ledger-cursor',
    statusCode: 409,
    message: 'Restart the report from the first page to get a consistent ledger view.',
  });
}

function ticketLedgerCostRestricted() {
  return new DomainRuleViolationError({
    code: 'TICKET_LEDGER_COST_RESTRICTED',
    slug: 'ticket-ledger-cost-restricted',
    statusCode: 403,
    message: 'Ticket cost access is required for this complete ledger view.',
  });
}

function pageSize(query: LedgerDateRange) {
  return (query.limit ?? 30) + 1;
}

class LedgerCursor {
  private readonly key = randomBytes(32);

  private sign(context: string, payload: string) {
    return createHmac('sha256', this.key).update(context).update('\0').update(payload).digest();
  }

  unpack<T>(cursor: string | undefined, context: string, version: string, schema: z.ZodType<T>) {
    if (!cursor) return null;
    try {
      const [payload, signature, unexpected] = cursor.split('.');
      if (!payload || !signature || unexpected !== undefined) throw staleCursor();
      const provided = Buffer.from(signature, 'base64url');
      const expected = this.sign(context, payload);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected))
        throw staleCursor();
      const decoded = positionSchema.parse(
        JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
      );
      if (decoded.version !== version) throw staleCursor();
      return schema.parse(decoded.key);
    } catch {
      throw staleCursor();
    }
  }

  pack(context: string, version: string, key: readonly unknown[]) {
    const payload = Buffer.from(JSON.stringify({ version, key })).toString('base64url');
    return payload + '.' + this.sign(context, payload).toString('base64url');
  }
}

function page<T>(rows: T[], limit: number, cursor: (item: T) => string) {
  const items = rows.slice(0, limit - 1);
  const last = items.at(-1);
  return { items, nextCursor: rows.length === limit && last ? cursor(last) : null };
}

@Injectable()
export class PrismaGeneralLedgerRepository implements GeneralLedgerRepository {
  private readonly cursor = new LedgerCursor();

  constructor(private readonly database: DatabaseLifecycleService) {}

  async journals(scope: ResolvedCompanyAccountingContext, query: LedgerDateRange) {
    return this.snapshot(scope, async (tx) => {
      const metadata = await this.reportContext(tx, scope, query);
      const context = this.cursorContext(scope, query, 'journals');
      const position = this.cursor.unpack(
        query.cursor,
        context,
        metadata.ledgerVersion,
        entryPosition,
      );
      const rows = await tx.$queryRaw<PostedJournal[]>(Prisma.sql`SELECT ${header}
        FROM accounting.journal_entries j
        WHERE (j.tenant_id,j.company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)
          AND (${scope.mayReadTicketCost} OR j.source_module IS DISTINCT FROM 'travel_ticketing' OR j.source_document_type NOT IN ('supplier_payment','supplier_correction'))
          AND j.accounting_date BETWEEN ${query.from}::date AND ${query.to}::date
          ${position ? Prisma.sql`AND (j.accounting_date,j.id)>(${position[0]}::date,${position[1]}::uuid)` : Prisma.empty}
        ORDER BY j.accounting_date,j.id LIMIT ${pageSize(query)}`);
      return {
        ...metadata,
        ...page(rows, pageSize(query), (v) =>
          this.cursor.pack(context, metadata.ledgerVersion, [v.accountingDate, v.id]),
        ),
      };
    });
  }

  searchJournals(scope: ResolvedCompanyAccountingContext, search: string) {
    const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(search) ? search : null;
    return this.snapshot(scope, (tx) =>
      tx.$queryRaw<PostedJournal[]>(Prisma.sql`SELECT ${header}
        FROM accounting.journal_entries j
        WHERE (j.tenant_id,j.company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)
          AND (j.id=${id}::uuid OR lower(j.journal_number)=lower(${search}))
          AND (${scope.mayReadTicketCost} OR
            j.source_module IS DISTINCT FROM 'travel_ticketing' OR coalesce(j.source_document_type NOT IN ('ticket_sale','supplier_payment','supplier_correction','receipt_adjustment'),true))
        ORDER BY j.accounting_date DESC,j.id DESC LIMIT 10`),
    );
  }

  async journal(scope: ResolvedCompanyAccountingContext, id: string) {
    return this.snapshot(scope, async (tx) => {
      const [journal] = await tx.$queryRaw<PostedJournal[]>(Prisma.sql`SELECT ${header}
        FROM accounting.journal_entries j
        WHERE (j.tenant_id,j.company_id,j.id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid)`);
      if (!journal) return null;
      if (
        !scope.mayReadTicketCost &&
        journal.sourceModule === 'travel_ticketing' &&
        (journal.sourceDocumentType === 'ticket_sale' ||
          ['supplier_payment', 'supplier_correction', 'receipt_adjustment'].includes(
            journal.sourceDocumentType ?? '',
          ))
      )
        throw ticketLedgerCostRestricted();
      const lines = await tx.$queryRaw<PostedJournalLine[]>(Prisma.sql`SELECT ${detail}
        FROM accounting.journal_lines l
        WHERE (l.tenant_id,l.company_id,l.journal_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid)
        ORDER BY l.line_number`);
      const [reversal] = await tx.$queryRaw<
        { id: string }[]
      >(Prisma.sql`SELECT id FROM accounting.journal_entries
        WHERE (tenant_id,company_id,reverses_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${id}::uuid)`);
      return { journal, lines, reversedById: reversal?.id ?? null };
    });
  }

  async accountLedger(
    scope: ResolvedCompanyAccountingContext,
    query: AccountLedgerQuery,
    bankOnly = false,
  ) {
    return this.snapshot(scope, async (tx) => {
      const metadata = await this.reportContext(tx, scope, query);
      const context = this.cursorContext(scope, query, 'account', query.accountId);
      const position = this.cursor.unpack(
        query.cursor,
        context,
        metadata.ledgerVersion,
        linePosition,
      );
      const [account] = await tx.$queryRaw<
        LedgerAccount[]
      >(Prisma.sql`SELECT id,code,name,status::text FROM accounting.accounts
        WHERE (tenant_id,company_id,id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${query.accountId}::uuid)
        ${bankOnly ? Prisma.sql`AND account_subtype='bank_account' AND is_posting_account AND NOT is_control_account` : Prisma.empty}`);
      if (!account) return null;
      if (!scope.mayReadTicketCost) {
        const [sensitive] = await tx.$queryRaw<{ present: boolean }[]>(Prisma.sql`SELECT EXISTS (
          SELECT 1 FROM accounting.journal_lines l JOIN accounting.journal_entries j
            ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
          WHERE (l.tenant_id,l.company_id,l.account_id)=
            (${scope.tenantId}::uuid,${scope.companyId}::uuid,${account.id}::uuid)
            AND j.source_module='travel_ticketing' AND j.source_document_type IN ('ticket_sale','supplier_payment','supplier_correction','receipt_adjustment')
            AND j.accounting_date<=${query.to}::date
            AND (j.source_document_type IN ('supplier_payment','supplier_correction') OR l.account_classification='expense' OR l.subledger_type='ticket_supplier')
        ) AS present`);
        if (sensitive?.present) throw ticketLedgerCostRestricted();
      }
      const scopedEntries = Prisma.sql`FROM accounting.journal_lines l
        JOIN accounting.journal_entries j ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
        WHERE (l.tenant_id,l.company_id,l.account_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,${account.id}::uuid)`;
      const [balances] = await tx.$queryRaw<LedgerTotals[]>(Prisma.sql`WITH amounts AS (
        SELECT coalesce(sum(l.base_debit-l.base_credit) FILTER (WHERE j.accounting_date<${query.from}::date),0.0000) AS opening,
          coalesce(sum(l.base_debit) FILTER (WHERE j.accounting_date>=${query.from}::date),0.0000) AS debit,
          coalesce(sum(l.base_credit) FILTER (WHERE j.accounting_date>=${query.from}::date),0.0000) AS credit
        ${scopedEntries} AND j.accounting_date<=${query.to}::date
      ) SELECT opening::text, debit::text AS "periodDebit",credit::text AS "periodCredit",
        (opening+debit-credit)::text AS closing FROM amounts`);
      if (!balances) throw new Error('Account ledger totals are unavailable.');
      const rows = await tx.$queryRaw<LedgerMovement[]>(Prisma.sql`WITH movements AS (
        SELECT ${detail}, j.id AS "journalId", j.journal_number AS "journalNumber",
          to_char(j.accounting_date,'YYYY-MM-DD') AS "accountingDate",
          ${transactionKind} AS "transactionKind", j.source_document_type AS "sourceDocumentType", j.reverses_id AS "reversesId",
          (${balances.opening}::numeric + sum(l.base_debit-l.base_credit) OVER (
            ORDER BY j.accounting_date,j.id,l.line_number ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW))::text AS "runningBalance"
        ${scopedEntries} AND j.accounting_date BETWEEN ${query.from}::date AND ${query.to}::date
      ) SELECT * FROM movements
        ${position ? Prisma.sql`WHERE ("accountingDate","journalId","lineNumber")>(${position[0]}::text,${position[1]}::uuid,${position[2]})` : Prisma.empty}
        ORDER BY "accountingDate","journalId","lineNumber" LIMIT ${pageSize(query)}`);
      return {
        ...metadata,
        account,
        totals: balances,
        ...page(rows, pageSize(query), (v) =>
          this.cursor.pack(context, metadata.ledgerVersion, [
            v.accountingDate,
            v.journalId,
            v.lineNumber,
          ]),
        ),
      };
    });
  }

  async management(
    scope: ResolvedCompanyAccountingContext,
    query: LedgerManagementQuery,
    includeBankReview = false,
  ): Promise<LedgerManagementReport> {
    return this.snapshot(scope, async (tx) => {
      await this.requireCompleteLedger(tx, scope, query.to);
      let metadata = await this.reportContext(tx, scope, query);
      if (query.view === 'cash-book' || query.view === 'receipts-and-payments') {
        const [catalogue] = await tx.$queryRaw<{ version: string }[]>(Prisma.sql`
          SELECT accounting.cash_book_catalog_version(${scope.tenantId}::uuid,${scope.companyId}::uuid) AS version`);
        if (!catalogue) throw new Error('Cash catalogue version unavailable.');
        metadata = { ...metadata, ledgerVersion: metadata.ledgerVersion + '.' + catalogue.version };
      }
      const context = this.cursorContext(scope, query, query.view, query.accountId);
      const position = this.cursor.unpack(
        query.cursor,
        context,
        metadata.ledgerVersion,
        reportPosition,
      );
      const [result] = await tx.$queryRaw<
        Pick<LedgerManagementReport, 'items' | 'groups' | 'totals' | 'accountGroupBreakdown'>[]
      >(managementQuery(scope, query, position?.[0], pageSize(query), includeBankReview));
      if (!result) throw new Error('Management report is unavailable.');
      return {
        ...metadata,
        ...result,
        ...page(result.items, pageSize(query), (item) =>
          this.cursor.pack(context, metadata.ledgerVersion, [item.key]),
        ),
      };
    });
  }

  async financialStatements(
    scope: ResolvedCompanyAccountingContext,
    query: FinancialStatementsQuery,
  ): Promise<FinancialStatementsReport> {
    return this.snapshot(scope, async (tx) => {
      await this.requireCompleteLedger(tx, scope, query.to);
      const metadata = await this.reportContext(tx, scope, query);
      const [statement] = await tx.$queryRaw<
        Omit<FinancialStatementsReport, keyof ReportContext>[]
      >(financialStatementsQuery(scope, query));
      if (!statement) throw new Error('Financial statements are unavailable.');
      return { ...metadata, ...statement };
    });
  }

  private async requireCompleteLedger(
    tx: Prisma.TransactionClient,
    scope: ResolvedCompanyAccountingContext,
    to: string,
  ) {
    if (scope.mayReadTicketCost) return;
    const [sensitive] = await tx.$queryRaw<{ present: boolean }[]>(Prisma.sql`SELECT EXISTS (
      SELECT 1 FROM accounting.journal_entries j
      WHERE (j.tenant_id,j.company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)
        AND j.source_module='travel_ticketing' AND j.source_document_type IN ('ticket_sale','supplier_payment','supplier_correction','receipt_adjustment')
        AND j.accounting_date<=${to}::date
    ) AS present`);
    if (sensitive?.present) throw ticketLedgerCostRestricted();
  }

  async trialBalance(scope: ResolvedCompanyAccountingContext, query: TrialBalanceQuery) {
    return this.snapshot(scope, async (tx) => {
      await this.requireCompleteLedger(tx, scope, query.to);
      const metadata = await this.reportContext(tx, scope, query);
      const context = this.cursorContext(
        scope,
        query,
        'trial_balance',
        JSON.stringify([query.subgroup, query.grouped ?? false]),
      );
      const position = this.cursor.unpack(
        query.cursor,
        context,
        metadata.ledgerVersion,
        query.grouped ? reportPosition : accountPosition,
      );
      // Resolve each scoped input once before joining. This keeps RLS evaluation
      // out of nested-loop rescans over the same historical entries or lines.
      const [result] = await tx.$queryRaw<
        {
          totals: TrialBalanceAmounts;
          rows: TrialBalanceRow[];
          accountGroupBreakdown: TrialBalanceReport['accountGroupBreakdown'];
        }[]
      >(
        Prisma.sql`WITH eligible_entries AS MATERIALIZED (
          SELECT id, accounting_date
          FROM accounting.journal_entries
          WHERE (tenant_id,company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)
            AND accounting_date<=${query.to}::date
        ), scoped_lines AS MATERIALIZED (
          SELECT journal_id,account_id,base_debit,base_credit
          FROM accounting.journal_lines
          WHERE (tenant_id,company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)
        ), grouped AS (
          SELECT l.account_id,
            coalesce(sum(l.base_debit-l.base_credit) FILTER (WHERE j.accounting_date<${query.from}::date),0.0000) AS opening,
            coalesce(sum(l.base_debit) FILTER (WHERE j.accounting_date>=${query.from}::date),0.0000) AS debit,
            coalesce(sum(l.base_credit) FILTER (WHERE j.accounting_date>=${query.from}::date),0.0000) AS credit
          FROM eligible_entries j JOIN scoped_lines l ON l.journal_id=j.id
          GROUP BY l.account_id
        ), balance AS MATERIALIZED (
          SELECT a.id::text AS id,a.code,a.name,a.status::text,
            a.reporting_subcategory::text AS subgroup,g.opening,g.debit,g.credit,
            (g.opening+g.debit-g.credit) AS closing
          FROM grouped g JOIN accounting.accounts a
            ON (a.tenant_id,a.company_id,a.id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,g.account_id)
          WHERE (g.opening<>0 OR g.debit<>0 OR g.credit<>0)
            ${query.subgroup ? Prisma.sql`AND a.reporting_subcategory::text=${query.subgroup}` : Prisma.empty}
        ), group_amounts AS (
          SELECT id, debit, credit, closing FROM balance
        ), totals AS (
          SELECT coalesce(sum(greatest(opening,0.0000)),0.0000)::text AS "openingDebit",
            coalesce(sum(greatest(-opening,0.0000)),0.0000)::text AS "openingCredit",
            coalesce(sum(debit),0.0000)::text AS "periodDebit",
            coalesce(sum(credit),0.0000)::text AS "periodCredit",
            coalesce(sum(greatest(closing,0.0000)),0.0000)::text AS "closingDebit",
            coalesce(sum(greatest(-closing,0.0000)),0.0000)::text AS "closingCredit"
          FROM balance
        ), display AS (
          SELECT id,code,name,status,subgroup,greatest(opening,0.0000) AS "openingDebit",
            greatest(-opening,0.0000) AS "openingCredit",debit AS "periodDebit",credit AS "periodCredit",
            greatest(closing,0.0000) AS "closingDebit",greatest(-closing,0.0000) AS "closingCredit"
          FROM balance
        ), result_rows AS (
          ${
            query.grouped
              ? Prisma.sql`SELECT subgroup AS id,'' AS code,subgroup AS name,'active' AS status,subgroup,
            sum("openingDebit") AS "openingDebit",sum("openingCredit") AS "openingCredit",
            sum("periodDebit") AS "periodDebit",sum("periodCredit") AS "periodCredit",
            sum("closingDebit") AS "closingDebit",sum("closingCredit") AS "closingCredit"
            FROM display GROUP BY subgroup`
              : Prisma.sql`SELECT * FROM display`
          }
        ), selected AS (
          SELECT id,code,name,status,subgroup,"openingDebit"::text AS "openingDebit",
            "openingCredit"::text AS "openingCredit","periodDebit"::text AS "periodDebit","periodCredit"::text AS "periodCredit",
            "closingDebit"::text AS "closingDebit","closingCredit"::text AS "closingCredit"
          FROM result_rows
          ${position ? Prisma.sql`WHERE id>${position[0]}` : Prisma.empty}
          ORDER BY id LIMIT ${pageSize(query)}
        )
        SELECT (SELECT to_jsonb(totals) FROM totals) AS totals,
          ${accountGroupBreakdown(scope)} AS "accountGroupBreakdown",
          coalesce((SELECT jsonb_agg(to_jsonb(selected) ORDER BY selected.id) FROM selected),'[]'::jsonb) AS rows`,
      );
      if (!result) throw new Error('Trial balance report is unavailable.');
      return {
        ...metadata,
        totals: result.totals,
        accountGroupBreakdown: result.accountGroupBreakdown ?? [],
        ...page(result.rows, pageSize(query), (v) =>
          this.cursor.pack(context, metadata.ledgerVersion, [v.id]),
        ),
      };
    });
  }

  private async reportContext(
    tx: Prisma.TransactionClient,
    scope: ResolvedCompanyAccountingContext,
    query: LedgerDateRange,
  ): Promise<ReportContext> {
    const [company] = await tx.$queryRaw<
      Pick<ReportContext, 'baseCurrency' | 'ledgerVersion'>[]
    >(Prisma.sql`
      SELECT c.base_currency AS "baseCurrency",coalesce(v.version,0)::text AS "ledgerVersion"
      FROM platform.companies c LEFT JOIN accounting.company_ledger_versions v
        ON (v.tenant_id,v.company_id)=(c.tenant_id,c.id)
      WHERE (c.tenant_id,c.id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)`);
    if (!company)
      throw new DomainRuleViolationError({
        code: 'COMPANY_NOT_FOUND',
        slug: 'company-not-found',
        statusCode: 404,
        message: 'The requested legal company is unavailable in this scope.',
      });
    return { ...company, from: query.from, to: query.to };
  }

  private cursorContext(
    scope: ResolvedCompanyAccountingContext,
    query: LedgerDateRange,
    report: string,
    account?: string,
  ) {
    return JSON.stringify([
      scope.tenantId,
      scope.companyId,
      scope.actorUserId,
      report,
      query.from,
      query.to,
      account ?? null,
    ]);
  }

  private snapshot<T>(
    scope: ResolvedCompanyAccountingContext,
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return this.database.runInTenantTransaction(
      {
        tenantId: scope.tenantId,
        companyId: scope.companyId,
        actorId: scope.actorUserId,
        scopeLevel: 'company',
      },
      callback,
      { isolationLevel: 'RepeatableRead' },
    );
  }
}
