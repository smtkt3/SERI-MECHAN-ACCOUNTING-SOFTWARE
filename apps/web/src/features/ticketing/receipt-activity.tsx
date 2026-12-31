'use client';

import { ChevronRight, CircleCheck, CircleAlert, Scale } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type {
  TicketDashboard,
  TicketDetail,
  TicketRefundPage,
  TicketRefundRecord,
} from '@erp/contracts';
import { parseFinancialDecimal } from '@erp/financial-math';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { companyReadKey } from '@/entities/company-queries';
import { erp } from '@/shared/api';
import { accountingDay, exact, localDay } from '@/shared/format';
import { Panel, Status } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { ticketPath, totalMoney } from './ticketing-data';

export function useReceiptRefunds(detail: TicketDetail | undefined, permitted: boolean) {
  const workspace = useCompany();
  const doc = detail?.document;
  const enabled = Boolean(
    permitted &&
    workspace.caps.permissions.includes('travel.ticketing.cost') &&
    doc?.kind === 'sale' &&
    doc.status === 'posted' &&
    doc.documentNumber,
  );
  const path = ticketPath + '/refunds/search';
  return useQuery({
    queryKey: companyReadKey(workspace, path, {}, enabled, {
      receipt: doc?.id,
      version: doc?.version,
    }),
    enabled,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      const rows: TicketRefundRecord[] = [];
      const seen = new Set<string>();
      let cursor: string | null = null;
      do {
        const page: TicketRefundPage = await erp<TicketRefundPage>(
          workspace.generation,
          path,
          workspace.scope,
          {},
          {
            method: 'POST',
            signal,
            body: { saleId: doc?.id, search: doc?.documentNumber, ...(cursor && { cursor }) },
          },
        );
        rows.push(
          ...page.items.filter(
            (item) => item.draft.saleId === doc?.id && item.status !== 'discarded',
          ),
        );
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor))
          throw new Error('Refund list changed. Refresh this receipt.');
        if (cursor) seen.add(cursor);
      } while (cursor);
      return rows;
    },
  });
}

// Match newest revisions to the corresponding ordered audit stream. Event and
// revision timestamps differ because the audit row is written after posting.
export function receiptHistory({ history, receiptEdit }: TicketDetail) {
  const changes = [...(receiptEdit?.changes ?? [])].sort((a, b) => a.version - b.version);
  const edits = changes.filter((c) => !c.service);
  const services = changes.filter((c) => c.service);
  return [...history]
    .reverse()
    .map((event) => {
      const change =
        event.action === 'correct-receipt'
          ? edits.pop()
          : event.action === 'post-change'
            ? services.pop()
            : undefined;
      return { ...event, change, reason: change?.reason, editor: change?.editor };
    })
    .reverse();
}

export function RefundActivity({
  rows,
  base,
  print = false,
}: {
  rows?: TicketRefundRecord[];
  base: string;
  print?: boolean;
}) {
  const list = rows?.filter((r) => !print || r.status === 'posted');
  if (!list?.length) return null;
  const table = (
    <table>
      <thead>
        <tr>
          <th>Refund</th>
          <th>Date</th>
          <th>Status</th>
          <th className="amount">Credit</th>
          <th className="amount">Against due</th>
          <th className="amount">Paid back</th>
          <th className="amount">Still owed</th>
        </tr>
      </thead>
      <tbody>
        {list.map((r) => (
          <tr key={r.id}>
            <td>
              {print ? (
                r.reference
              ) : (
                <WorkspaceLink className="text-link" href={base + '/ticketing/refund-' + r.id}>
                  {r.reference}
                </WorkspaceLink>
              )}
              {r.draft.pricing?.plan?.parentId
                ? ' · Settlement'
                : typeof r.draft.pricing?.ancillaryIndex === 'number' ||
                    r.draft.pricing?.plan?.kind === 'service'
                  ? ' · Ancillary'
                  : r.draft.pricing?.lines.some((q) => q.serviceIndex)
                    ? ' · Ticket & services'
                    : ' · Ticket'}
            </td>
            <td>{accountingDay(r.draft.entryDate)}</td>
            <td>{print ? r.status : <Status value={r.status} />}</td>
            <td className="amount">{r.breakdown ? exact(r.breakdown.netCredit) : '—'}</td>
            <td className="amount">{r.breakdown ? exact(r.breakdown.dueOffset) : '—'}</td>
            <td className="amount">
              {r.breakdown ? exact(r.breakdown.paidNow ?? r.breakdown.payout) : '—'}
            </td>
            <td className="amount">{r.progress ? exact(r.progress.customer) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return print ? (
    table
  ) : (
    <Panel title="Refunds">
      <div className="table-region">{table}</div>
    </Panel>
  );
}

export function ReceiptCheck({
  detail,
  refunds,
}: {
  detail: TicketDetail;
  refunds?: TicketRefundRecord[];
}) {
  const { caps, timezone } = useCompany();
  const permitted =
    caps.permissions.includes('travel.reporting.read') &&
    caps.permissions.includes('accounting.ledger.read');
  const today = localDay(timezone);
  const dashboard = useCompanyQuery<TicketDashboard>(
    ticketPath + '/reports/dashboard',
    { asOf: today, from: today, to: today },
    permitted,
  );
  if (!permitted) return null;
  const { document: doc, receiptEdit, saleItem } = detail;
  const actual = receiptEdit?.collected;
  const credits = refunds?.filter((r) => r.status === 'posted');
  const offset = credits?.every((r) => r.breakdown)
    ? totalMoney(credits.map((r) => r.breakdown?.dueOffset ?? '0'))
    : null;
  const gap =
    doc.amount && actual && saleItem && offset
      ? parseFinancialDecimal(doc.amount).minus(actual).minus(offset).minus(saleItem.remaining)
      : null;
  const rec = dashboard.data?.reconciliation;
  const result = (value?: string | null) =>
    typeof value !== 'string'
      ? 'Unavailable'
      : parseFinancialDecimal(value).isZero()
        ? 'Balanced'
        : 'Difference ' + exact(value);
  const available = !dashboard.isError && !dashboard.isFetching;
  const difference =
    (gap !== null && !gap.isZero()) ||
    (available &&
      [rec?.arDifference, rec?.apDifference].some(
        (value) => typeof value === 'string' && !parseFinancialDecimal(value).isZero(),
      ));
  const verified =
    available &&
    gap &&
    !difference &&
    typeof rec?.arDifference === 'string' &&
    typeof rec.apDifference === 'string';
  const Icon = difference ? CircleAlert : verified ? CircleCheck : Scale;
  return (
    <details className="panel receipt-history receipt-check">
      <summary>
        <Icon size={16} /> Receipt and ledger
        <span data-check={difference ? 'difference' : verified ? 'balanced' : 'pending'}>
          {difference
            ? 'Review difference'
            : verified
              ? 'Balanced'
              : dashboard.isFetching
                ? 'Checking…'
                : 'Check incomplete'}
        </span>
        <ChevronRight size={16} />
      </summary>
      <div className="receipt-check-details">
        <div>
          <strong>Receipt · {result(gap?.toFixed(4))}</strong>
          {gap && (
            <p>
              Selling {exact(doc.amount ?? '0')} − collected {exact(actual ?? '0')} − credits
              applied {exact(offset ?? '0')} = due {exact(saleItem?.remaining ?? '0')}
            </p>
          )}
        </div>
        <div>
          <strong>Company ledger · {accountingDay(today)}</strong>
          <p>
            {dashboard.isFetching
              ? 'Checking…'
              : dashboard.isError
                ? 'Check unavailable'
                : 'Receivables ' +
                  result(rec?.arDifference) +
                  ' · Payables ' +
                  result(rec?.apDifference)}
          </p>
        </div>
      </div>
    </details>
  );
}
