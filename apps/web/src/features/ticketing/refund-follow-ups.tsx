'use client';
import { parseFinancialDecimal } from '@erp/financial-math';
import { allowsSection, type TicketRefundPage } from '@erp/contracts';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import WorkspaceLink from '@/shared/workspace-link';
import { exact, accountingDay } from '@/shared/format';
import { Failure } from '@/shared/ui';

export function RefundFollowUps({ base, overdue = false }: { base: string; overdue?: boolean }) {
  const { caps } = useCompany();
  const show =
    caps.permissions.includes('travel.ticketing.cost') &&
    allowsSection(caps.sectionAccess, '/ticketing/refund');
  const results = useCompanyQuery<TicketRefundPage>(
    'travel/ticketing/refunds/search',
    {},
    show,
    undefined,
    { queue: overdue ? 'overdue' : 'supplier' },
  );
  if (!show) return null;
  const rows = results.data?.items ?? [];
  if (!rows.length && !results.error) return null;
  return (
    <details className="panel print:hidden">
      <summary className="panel-heading">
        <strong>
          {overdue ? 'Overdue refunds' : 'Outstanding supplier refunds'} · {rows.length}
          {results.data?.nextCursor ? '+' : ''}
        </strong>
      </summary>
      {results.error ? (
        <Failure error={results.error} />
      ) : (
        <div className="table-region">
          <table>
            <thead>
              <tr>
                <th>Receipt / refund</th>
                <th>Source</th>
                <th>Follow up by</th>
                <th className="amount">Expected</th>
                <th className="amount">Recovered</th>
                <th className="amount">Outstanding</th>
                <th className="amount">Customer balance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const expected = r.breakdown?.expected ?? '0',
                  remaining = r.progress?.supplier ?? '0';
                return (
                  <tr key={r.id}>
                    <td>
                      <WorkspaceLink
                        className="text-link"
                        href={base + '/ticketing/refund-' + r.id}
                      >
                        {r.receiptNumber} · {r.reference}
                      </WorkspaceLink>
                      {r.progress?.disputed && ' · Disputed'}
                    </td>
                    <td>
                      {Array.from(
                        new Set(
                          r.progress?.items
                            .filter((i) => /[1-9]/.test(i.remaining))
                            .map((i) => i.source),
                        ),
                      ).join(', ') || '—'}
                    </td>
                    <td>
                      {r.draft.pricing?.plan?.dueDate
                        ? accountingDay(r.draft.pricing.plan.dueDate)
                        : '—'}
                    </td>
                    <td className="amount">{exact(expected)}</td>
                    <td className="amount">
                      {exact(parseFinancialDecimal(expected).minus(remaining).toFixed(4))}
                    </td>
                    <td className="amount">{exact(remaining)}</td>
                    <td className="amount">{exact(r.progress?.customer ?? '0')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <WorkspaceLink href={base + '/ticketing/refund'} className="text-link">
        All refunds
      </WorkspaceLink>
    </details>
  );
}
