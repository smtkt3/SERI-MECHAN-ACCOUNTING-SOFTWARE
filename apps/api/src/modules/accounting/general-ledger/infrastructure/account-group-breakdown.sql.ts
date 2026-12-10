import { Prisma } from '@erp/database';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

// group_amounts contains one unpaginated row per account from the parent report.
export function accountGroupBreakdown(scope: ResolvedCompanyAccountingContext) {
  return Prisma.sql`(
    SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY classification, lower(subgroup), "subgroupId"), '[]'::jsonb)
    FROM (
      SELECT g.classification::text AS classification, g.id AS "subgroupId", g.name AS subgroup,
        sum(m.debit)::text AS debit, sum(m.credit)::text AS credit, sum(m.closing)::text AS closing
      FROM group_amounts m
      JOIN accounting.accounts a ON (a.tenant_id,a.company_id,a.id)=
        (${scope.tenantId}::uuid,${scope.companyId}::uuid,m.id::uuid)
      JOIN accounting.account_groups g ON (g.tenant_id,g.company_id,g.id,g.classification)=
        (a.tenant_id,a.company_id,a.account_group_id,a.classification)
      GROUP BY g.classification,g.id,g.name
    ) r
  )`;
}
