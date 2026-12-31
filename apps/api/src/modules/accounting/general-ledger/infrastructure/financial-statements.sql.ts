import type { FinancialStatementsQuery } from '@erp/contracts';
import { transactionKind } from './transaction-kind.sql';
import { Prisma } from '@erp/database';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export function financialStatementsQuery(
  scope: ResolvedCompanyAccountingContext,
  query: FinancialStatementsQuery,
) {
  // Drill and totals share one ledger snapshot, including reversals and cash classification.
  const filter =
    query.detail === 'cash'
      ? Prisma.sql`SELECT e.id,e.accounting_date,e.journal_number,e.source_type,e.cash_amount AS amount
      FROM cash_events e JOIN dates d ON d.slot=${query.period}
      WHERE e.accounting_date BETWEEN d.first_day AND d.last_day AND e.flow<>'transfer'
      AND (${query.line}='net' OR e.flow=${query.line})`
      : Prisma.sql`SELECT e.id,e.accounting_date,e.journal_number,e.source_type,
      sum(CASE WHEN l.classification='asset' THEN l.amount ELSE -l.amount END) AS amount
      FROM ledger l JOIN entries e ON l.journal_id=e.id JOIN dates d ON d.slot=${query.period}
      WHERE e.accounting_date<=d.position_day AND (CASE
        WHEN ${query.line}='cash' THEN l.is_cash
        WHEN ${query.line}='earnings' THEN l.classification IN ('income','expense')
        ELSE 'account:'||l.code=${query.line} AND l.classification IN ('asset','liability','equity') END)
      GROUP BY e.id,e.accounting_date,e.journal_number,e.source_type`;
  const detail = query.detail
    ? Prisma.sql`(
    WITH movements AS MATERIALIZED (${filter})
    SELECT jsonb_build_object('count',count(*),'total',coalesce(sum(amount),0)::text,
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.date DESC,p.number,p.id) FROM (
      SELECT id,accounting_date AS date,journal_number AS number,coalesce(source_type,'journal') AS source,amount::text AS amount,
        (SELECT ${transactionKind} FROM accounting.journal_entries j WHERE
          (j.tenant_id,j.company_id,j.id)=(${scope.tenantId}::uuid,${scope.companyId}::uuid,movements.id)) AS "transactionKind"
      FROM movements ORDER BY accounting_date DESC,journal_number,id LIMIT 50 OFFSET ${(parseInt(query.page ?? '1', 10) - 1) * 50}
    ) p),'[]'::jsonb)) FROM movements
  )`
    : Prisma.sql`NULL::jsonb`;
  return Prisma.sql`
    WITH input AS (
      SELECT ${scope.tenantId}::uuid AS tenant_id, ${scope.companyId}::uuid AS company_id,
        ${query.from}::date AS first_day, ${query.to}::date AS last_day,
        ${query.compareTo ?? null}::date AS comparison
    ), dates AS (
      SELECT 'current' AS slot, first_day, last_day, last_day AS position_day FROM input
      UNION ALL
      SELECT 'comparative', (first_day - interval '1 year')::date, (last_day - interval '1 year')::date,
        coalesce(comparison, (
          SELECT max(p.end_date)
          FROM accounting.financial_years y JOIN accounting.financial_years p
            ON (p.tenant_id,p.company_id)=(y.tenant_id,y.company_id)
            AND p.end_date < y.start_date AND p.status <> 'draft'
          WHERE (y.tenant_id,y.company_id)=(input.tenant_id,input.company_id)
            AND y.end_date=last_day AND y.status <> 'draft'
        ), (last_day - interval '1 year')::date)
      FROM input
    ), company AS (
      SELECT c.legal_name, c.registration_number, c.base_currency
      FROM input i JOIN platform.companies c ON (c.tenant_id,c.id)=(i.tenant_id,i.company_id)
    ), cash_catalogue AS MATERIALIZED (
      SELECT a.id FROM input i CROSS JOIN LATERAL accounting.cash_book_accounts(i.tenant_id,i.company_id) a
    ), entries AS MATERIALIZED (
      SELECT j.id, j.accounting_date, j.journal_number, j.base_currency,
        coalesce(o.source_module,j.source_module) AS source_module,
        coalesce(o.source_document_type,j.source_document_type) AS source_type
      FROM input i JOIN accounting.journal_entries j
        ON (j.tenant_id,j.company_id)=(i.tenant_id,i.company_id)
      LEFT JOIN accounting.journal_entries o
        ON (o.tenant_id,o.company_id,o.id)=(j.tenant_id,j.company_id,j.reverses_id)
      WHERE j.accounting_date <= i.last_day
    ), ledger AS MATERIALIZED (
      SELECT e.id AS journal_id, e.accounting_date, a.id AS account_id, a.code, a.name,
        a.reporting_subcategory::text AS category, a.account_subtype, l.account_classification::text AS classification,
        cc.id IS NOT NULL AS is_cash, l.base_debit-l.base_credit AS amount
      FROM input i JOIN accounting.journal_lines l ON (l.tenant_id,l.company_id)=(i.tenant_id,i.company_id)
      JOIN entries e ON e.id=l.journal_id
      JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=(l.tenant_id,l.company_id,l.account_id)
      LEFT JOIN cash_catalogue cc ON cc.id=a.id
    ), balances AS (
      SELECT code, name, classification, category, is_cash,
        coalesce(sum(amount) FILTER (WHERE accounting_date <= i.last_day),0) AS current,
        coalesce(sum(amount) FILTER (WHERE accounting_date <= d.position_day),0) AS comparative
      FROM ledger CROSS JOIN input i CROSS JOIN dates d WHERE d.slot='comparative'
      GROUP BY account_id, code, name, classification, category, is_cash
    ), position AS (
      SELECT code, name, CASE WHEN is_cash THEN 'cash' ELSE category END AS category,
        current * CASE WHEN classification='asset' THEN 1 ELSE -1 END AS current,
        comparative * CASE WHEN classification='asset' THEN 1 ELSE -1 END AS comparative
      FROM balances WHERE classification IN ('asset','liability','equity')
        AND (current<>0 OR comparative<>0)
      UNION ALL
      SELECT '', 'Unclosed earnings / (losses)', 'retained_earnings',
        coalesce(-sum(current),0), coalesce(-sum(comparative),0)
      FROM balances WHERE classification IN ('income','expense')
    ), cash_by_account AS (
      SELECT d.slot, l.account_id, l.code, l.name,
        coalesce(sum(l.amount) FILTER (WHERE l.accounting_date<d.first_day),0) AS opening,
        coalesce(sum(l.amount) FILTER (WHERE l.accounting_date<=d.last_day),0) AS closing,
        coalesce(sum(l.amount) FILTER (WHERE l.accounting_date<=d.position_day),0) AS position_closing
      FROM dates d CROSS JOIN ledger l WHERE l.is_cash
      GROUP BY d.slot,l.account_id,l.code,l.name
    ), journals AS (
      SELECT e.id, e.accounting_date, e.journal_number, e.source_module, e.source_type,
        sum(l.amount) FILTER (WHERE l.is_cash) AS cash_amount,
        bool_or(l.amount>0) FILTER (WHERE l.is_cash) AND
          bool_or(l.amount<0) FILTER (WHERE l.is_cash) AS mixed_cash,
        count(*) FILTER (WHERE NOT l.is_cash AND l.amount<>0) AS counterparts,
        min(l.category) FILTER (WHERE NOT l.is_cash AND l.amount<>0) AS category,
        count(DISTINCT l.category) FILTER (WHERE NOT l.is_cash AND l.amount<>0) AS category_count,
        bool_and(coalesce(l.account_subtype='fixed_asset',false))
          FILTER (WHERE NOT l.is_cash AND l.amount<>0) AS fixed_assets,
        bool_and(coalesce(l.account_subtype='share_capital',false))
          FILTER (WHERE NOT l.is_cash AND l.amount<>0) AS share_capital,
        bool_or(l.amount>0) FILTER (WHERE NOT l.is_cash) AND
          bool_or(l.amount<0) FILTER (WHERE NOT l.is_cash) AS mixed_counterparts
      FROM entries e JOIN ledger l ON l.journal_id=e.id CROSS JOIN dates d
      WHERE d.slot='comparative' AND e.accounting_date>=d.first_day
      GROUP BY e.id,e.accounting_date,e.journal_number,e.source_module,e.source_type
      HAVING bool_or(l.is_cash AND l.amount<>0)
    ), cash_events AS MATERIALIZED (
      SELECT j.*, CASE
        WHEN counterparts=0 AND cash_amount=0 THEN 'transfer'
        -- A payment reclassification can move between accounts in the same journal as a price correction.
        WHEN source_module='travel_ticketing' AND source_type='receipt_adjustment'
          THEN CASE WHEN cash_amount=0 THEN 'transfer' ELSE 'ticketCustomers' END
        WHEN mixed_cash OR cash_amount=0 THEN 'unclassified'
        WHEN source_module='travel_ticketing' AND source_type='receipt_voucher' AND cash_amount>0 THEN 'ticketCustomers'
        WHEN source_module='travel_ticketing' AND source_type='supplier_payment' AND cash_amount<0 THEN 'ticketSuppliers'
        WHEN source_module='travel_ticketing' AND source_type='ticket_refund' THEN 'ticketRefunds'
        -- Bank proceeds are net of merchant fees. The customer collection itself stays in clearing.
        WHEN source_module='travel_ticketing' AND source_type IN ('card_settlement','card_recovery') AND cash_amount>0
          THEN 'ticketCustomers'
        WHEN source_module='travel_ticketing' AND source_type='card_chargeback' AND cash_amount<0 THEN 'ticketRefunds'
        WHEN mixed_counterparts THEN 'unclassified'
        -- Salary releases and recoverable wage advances settle through control accounts.
        -- Payroll accruals and deductions without a cash movement stay out of this report.
        WHEN source_module='payroll' AND source_type IN ('payroll_settlement','payroll_advance')
          THEN CASE WHEN cash_amount<0 THEN 'operatingPayments' ELSE 'operatingReceipts' END
        WHEN fixed_assets AND cash_amount<0 THEN 'assetPurchases'
        WHEN share_capital AND cash_amount>0 THEN 'shareIssues'
        WHEN category_count=1 AND category='tax_expense' THEN 'tax'
        WHEN category_count=1 AND category='operating_revenue' AND cash_amount>0 THEN 'operatingReceipts'
        WHEN category_count=1 AND category IN ('direct_cost','operating_expense') AND cash_amount<0 THEN 'operatingPayments'
        ELSE 'unclassified' END AS flow
      FROM journals j
    ), period_movement AS (
      SELECT d.slot,e.flow,sum(e.cash_amount) AS amount,count(*) AS journal_count
      FROM dates d JOIN cash_events e ON e.accounting_date BETWEEN d.first_day AND d.last_day
      WHERE e.flow<>'transfer'
      GROUP BY d.slot,e.flow
    ), report_periods AS (
      SELECT d.slot,jsonb_build_object(
        'from',d.first_day,'to',d.last_day,'positionDate',d.position_day,
        'hasPositionHistory',EXISTS(SELECT 1 FROM entries e WHERE e.accounting_date<=d.position_day),
        'hasCashHistory',EXISTS(SELECT 1 FROM entries e WHERE e.accounting_date<=d.last_day),
        'positionDifference',coalesce((SELECT sum(l.amount) FROM ledger l WHERE l.accounting_date<=d.position_day),0)::text,
        'cashOpening',a.opening::text,'cashClosing',a.closing::text,
        'cashDifference',(a.opening+m.net-a.closing)::text,
        'cashPositionDifference',(a.position_closing-
          CASE WHEN d.slot='current' THEN p.current ELSE p.comparative END)::text,
        'cashPositionClosing',a.position_closing::text,
        'movements',m.lines,'unclassifiedCount',m.unclassified,
        'mixedCurrency',EXISTS(SELECT 1 FROM entries e CROSS JOIN company c
          WHERE e.accounting_date<=greatest(d.last_day,d.position_day) AND e.base_currency<>c.base_currency),
        'negativeCash',a.negative_cash
      ) AS data
      FROM dates d
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(opening),0) AS opening, coalesce(sum(closing),0) AS closing,
          coalesce(sum(position_closing),0) AS position_closing,
          coalesce(bool_or(opening<0 OR closing<0 OR position_closing<0),false) AS negative_cash
        FROM cash_by_account a WHERE a.slot=d.slot
      ) a
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(amount),0) AS net,coalesce(jsonb_object_agg(flow,amount::text),'{}') AS lines,
          coalesce(sum(journal_count) FILTER(WHERE flow='unclassified'),0) AS unclassified
        FROM period_movement m WHERE m.slot=d.slot
      ) m
      CROSS JOIN (
        SELECT coalesce(sum(current),0) AS current,coalesce(sum(comparative),0) AS comparative
        FROM position WHERE category='cash'
      ) p
    )
    SELECT ${detail} AS activity, c.legal_name AS "legalName", c.registration_number AS "registrationNumber",
      (SELECT p.accounting_framework::text FROM config.accounting_policy_versions p CROSS JOIN input i
        WHERE (p.tenant_id,p.company_id)=(i.tenant_id,i.company_id)
          AND p.status IN ('approved','superseded') AND p.approved_at IS NOT NULL
          AND p.accounting_framework<>'unconfigured' AND p.effective_from<=i.last_day
          AND (p.effective_to IS NULL OR p.effective_to>=i.last_day)
        ORDER BY p.effective_from DESC,p.policy_version DESC LIMIT 1) AS framework,
      (SELECT data FROM report_periods WHERE slot='current') AS current,
      (SELECT data FROM report_periods WHERE slot='comparative') AS comparative,
      coalesce((SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,'category',category,
        'current',current::text,'comparative',comparative::text) ORDER BY code,name) FROM position),'[]') AS position,
      coalesce((SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,'opening',opening::text,
        'closing',closing::text,'positionClosing',position_closing::text) ORDER BY code,name)
        FROM cash_by_account WHERE slot='current' AND (opening<>0 OR closing<>0)),'[]') AS "cashAccounts",
      coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT e.id,e.journal_number AS number,e.accounting_date AS date,e.cash_amount::text AS amount
        FROM cash_events e CROSS JOIN input i WHERE e.flow='unclassified' AND
          (e.accounting_date BETWEEN i.first_day AND i.last_day OR EXISTS (
            SELECT 1 FROM dates d WHERE d.slot='comparative' AND e.accounting_date BETWEEN d.first_day AND d.last_day
          ))
        ORDER BY e.accounting_date DESC,e.journal_number,e.id LIMIT 50
      ) x),'[]') AS exceptions
    FROM company c`;
}
