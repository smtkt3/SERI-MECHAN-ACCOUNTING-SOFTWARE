import { Injectable } from '@nestjs/common';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import type { DiagnosticsStore } from '../application/diagnostics.service';

@Injectable()
export class PostgresDiagnosticsStore implements DiagnosticsStore {
  constructor(private readonly db: DatabaseLifecycleService) {}
  capacity() {
    const pool = this.db.getPool();
    if (!pool) return 'unknown' as const;
    return pool.waitingCount > 0 ? ('waiting' as const) : ('available' as const);
  }
  async journals(ctx: AuthenticatedRequestContext) {
    const scope = toDatabaseTenantScope(ctx);
    return this.db.runInTenantTransaction(scope, async (tx) => {
      const [result] = await tx.$queryRaw<{ checked: number; inconsistent: number }[]>`
        WITH recent AS MATERIALIZED (
          SELECT tenant_id, company_id, id FROM accounting.journal_entries
          WHERE tenant_id=${scope.tenantId}::uuid AND company_id=${scope.companyId}::uuid
          ORDER BY accounting_date DESC, id DESC LIMIT 50
        ), totals AS (
          SELECT j.id, count(l.line_number) n, max(l.line_number) last_line,
            sum(l.base_debit) debit, sum(l.base_credit) credit
          FROM recent j LEFT JOIN accounting.journal_lines l
            ON (l.tenant_id,l.company_id,l.journal_id)=(j.tenant_id,j.company_id,j.id)
          GROUP BY j.id
        )
        SELECT count(*)::int AS checked,
          (count(*) FILTER (WHERE n < 2 OR n <> last_line OR debit IS DISTINCT FROM credit OR debit <= 0))::int AS inconsistent
        FROM totals`;
      return result ?? null;
    });
  }
}
