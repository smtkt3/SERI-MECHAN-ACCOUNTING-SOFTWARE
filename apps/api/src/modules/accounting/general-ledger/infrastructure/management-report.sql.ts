import type { LedgerManagementQuery } from '@erp/contracts';
import { Prisma } from '@erp/database';
import { accountGroupBreakdown } from './account-group-breakdown.sql';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export function managementQuery(
  scope: ResolvedCompanyAccountingContext,
  query: LedgerManagementQuery,
  after: string | undefined,
  limit: number,
) {
  const cashBook = query.view === 'cash-book';
  const cashReport = cashBook || query.view === 'receipts-and-payments';
  const position = after ? Prisma.sql`AND key > ${after}` : Prisma.empty;
  const scopeFilter = Prisma.sql`(l.tenant_id,l.company_id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid)`;
  const catalogue = Prisma.sql`accounting.cash_book_accounts(${scope.tenantId}::uuid,${scope.companyId}::uuid)`;
  const ledger = Prisma.sql`
    SELECT l.account_id, l.account_classification::text AS classification,
      l.line_number, l.base_debit, l.base_credit, j.id AS journal_id, j.accounting_date, j.journal_number,
      coalesce(j.source_module='travel_ticketing' AND j.source_document_type IN ('supplier_correction','receipt_adjustment'),false) AS corrective,
      coalesce(l.description,j.description) AS details, j.description AS journal_description,
      a.code, a.name, a.account_subtype, a.reporting_subcategory::text AS category
    FROM accounting.journal_lines l
    JOIN accounting.journal_entries j
      ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
    JOIN ${cashReport ? catalogue : Prisma.sql`accounting.accounts`} a ON (a.tenant_id,a.company_id,a.id)=(l.tenant_id,l.company_id,l.account_id)
    WHERE ${scopeFilter} AND j.accounting_date <= ${query.to}::date
      ${
        query.view === 'profit-loss'
          ? Prisma.sql`AND l.account_classification IN ('income','expense')
        AND j.accounting_date >= ${query.from}::date`
          : Prisma.empty
      }`;
  const summaries = Prisma.sql`
    SELECT code || ':' || account_id::text || ':' || classification AS key, account_id AS "accountId", code, name,
      category, classification,
      coalesce(sum(base_debit-base_credit) FILTER (WHERE accounting_date < ${query.from}::date),0.0000)::text AS opening,
      coalesce(sum(CASE WHEN corrective AND ${cashReport}::boolean THEN 0 ELSE base_debit END) FILTER (WHERE accounting_date >= ${query.from}::date),0.0000)::text AS debit,
      coalesce(sum(base_debit-base_credit) FILTER (WHERE corrective AND ${cashReport}::boolean AND accounting_date >= ${query.from}::date),0.0000)::text AS adjustment,
      coalesce(sum(CASE WHEN corrective AND ${cashReport}::boolean THEN 0 ELSE base_credit END) FILTER (WHERE accounting_date >= ${query.from}::date),0.0000)::text AS credit,
      sum(base_debit-base_credit)::text AS closing,
      coalesce(sum(base_debit-base_credit) FILTER (WHERE accounting_date <= ${query.from}::date),0.0000)::text AS comparison
    FROM ledger GROUP BY account_id, code, name, category, classification`;
  if (!cashReport) {
    return Prisma.sql`WITH ledger AS MATERIALIZED (${ledger}), accounts AS MATERIALIZED (${summaries}),
      group_amounts AS (
        SELECT "accountId" AS id, debit::numeric, credit::numeric, closing::numeric FROM accounts
        ${query.view === 'balance-sheet' ? Prisma.sql`WHERE classification IN ('asset','liability','equity')` : Prisma.empty}
      ),
      selected AS (SELECT * FROM accounts WHERE true
        ${query.view === 'balance-sheet' ? Prisma.sql`AND classification IN ('asset','liability','equity')` : Prisma.empty}
        ${position} ORDER BY key LIMIT ${limit}),
      grouped AS (
        SELECT classification || ':' || category AS key, '' AS "accountId",
          '' AS code, category AS name, category, classification,
          sum(adjustment::numeric)::text AS adjustment,sum(opening::numeric)::text AS opening,sum(debit::numeric)::text AS debit,
          sum(credit::numeric)::text AS credit,sum(closing::numeric)::text AS closing,
          sum(comparison::numeric)::text AS comparison
        FROM accounts GROUP BY classification,category)
      SELECT coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY key) FROM selected s),'[]'::jsonb) AS items,
        coalesce((SELECT jsonb_agg(to_jsonb(g) ORDER BY key) FROM grouped g),'[]'::jsonb) AS groups,
        ${accountGroupBreakdown(scope)} AS "accountGroupBreakdown",
        jsonb_build_object('received','0.0000','paid','0.0000','adjustment','0.0000') AS totals`;
  }

  const movements = cashBook
    ? Prisma.sql`
      SELECT to_char(accounting_date,'YYYY-MM-DD') || ':' || journal_id::text || ':' || lpad(line_number::text,5,'0') AS key,
        journal_id AS "journalId",journal_number AS number,to_char(accounting_date,'YYYY-MM-DD') AS day,
        code || ' · ' || name AS account, details AS description,
        CASE WHEN account_subtype='bank_account' THEN 0.0000 ELSE base_debit-base_credit END AS cash,
        CASE WHEN account_subtype='bank_account' THEN base_debit-base_credit ELSE 0.0000 END AS bank,
        CASE WHEN corrective THEN 0.0000 ELSE base_debit END AS received,
        CASE WHEN corrective THEN 0.0000 ELSE base_credit END AS paid,
        CASE WHEN corrective THEN base_debit-base_credit ELSE 0.0000 END AS adjustment
      FROM ledger WHERE accounting_date >= ${query.from}::date`
    : Prisma.sql`
      SELECT to_char(accounting_date,'YYYY-MM-DD') || ':' || journal_id::text AS key,
        journal_id AS "journalId",journal_number AS number,to_char(accounting_date,'YYYY-MM-DD') AS day,
        null::text AS account, journal_description AS description,
        coalesce(sum(base_debit-base_credit) FILTER (WHERE account_subtype<>'bank_account'),0.0000) AS cash,
        coalesce(sum(base_debit-base_credit) FILTER (WHERE account_subtype='bank_account'),0.0000) AS bank,
        CASE WHEN corrective THEN 0.0000 ELSE greatest(sum(base_debit-base_credit),0.0000) END AS received,
        CASE WHEN corrective THEN sum(base_debit-base_credit) ELSE 0.0000 END AS adjustment,
        CASE WHEN corrective THEN 0.0000 ELSE greatest(-sum(base_debit-base_credit),0.0000) END AS paid
      FROM ledger WHERE accounting_date >= ${query.from}::date
      GROUP BY accounting_date,journal_id,journal_number,journal_description,corrective
      HAVING sum(base_debit-base_credit) <> 0`;
  return Prisma.sql`
    WITH ledger AS MATERIALIZED (${ledger}), movements AS MATERIALIZED (${movements}),
    selected AS (SELECT key,"journalId",number,day,account,description,cash::text,bank::text,received::text,paid::text,adjustment::text
      FROM movements WHERE true ${position} ORDER BY key LIMIT ${limit}),
    accounts AS (${
      cashBook
        ? Prisma.sql`
      SELECT a.code || ':' || a.id::text || ':' || a.classification::text AS key,
        a.id AS "accountId",a.code,a.name,a.reporting_subcategory::text AS category,a.classification::text,
        coalesce(s.opening,'0.0000') AS opening,coalesce(s.debit,'0.0000') AS debit,
        coalesce(s.credit,'0.0000') AS credit,coalesce(s.adjustment,'0.0000') AS adjustment,
        coalesce(s.closing,'0.0000') AS closing,coalesce(s.comparison,'0.0000') AS comparison
      FROM ${catalogue} a LEFT JOIN (${summaries}) s ON s."accountId"=a.id`
        : Prisma.sql`SELECT NULL::text AS key WHERE false`
    })
    SELECT coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY key) FROM selected s),'[]'::jsonb) AS items,
      coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY key) FROM accounts a),'[]'::jsonb) AS groups,
      ${cashBook ? Prisma.sql`(SELECT coalesce(sum(closing::numeric),0.0000)::text FROM accounts) AS "cashClosing",` : Prisma.empty}
      (SELECT jsonb_build_object('received',coalesce(sum(received),0.0000)::text,
        'paid',coalesce(sum(paid),0.0000)::text,'adjustment',coalesce(sum(adjustment),0.0000)::text) FROM movements) AS totals`;
}
