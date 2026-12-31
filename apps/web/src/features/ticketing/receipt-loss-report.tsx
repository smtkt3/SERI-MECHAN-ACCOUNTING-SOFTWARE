'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, TrendingDown } from 'lucide-react';
import {
  allowsSection,
  receiptLossQuerySchema,
  receiptLossReadSchema,
  type ReceiptLossReport,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { erp } from '@/shared/api';
import { DateInput } from '@/shared/date-input';
import { accountingDay, eventTime, exact, groupedDigits, localDay } from '@/shared/format';
import { Failure, Notice, PageHeading, Panel } from '@/shared/ui';
import WorkspaceLink from '@/shared/workspace-link';
import { receiptLossPath, useReceiptLossInbox } from './receipt-loss-bell';

interface Range {
  from: string;
  to: string;
}
const pageSize = 50;

export function lossRange(from: string | null, to: string | null, today: string): Range {
  if (from && to && receiptLossQuerySchema.safeParse({ from, to }).success) return { from, to };
  return { from: today.slice(0, 8) + '01', to: today };
}

export function unreadLosses(data: ReceiptLossReport) {
  if (!data.eligible) return [];
  return data.items.filter((item) => item.unread).map((item) => item.id);
}

// Preserve smaller losses at database precision without rounding a nonzero value to zero.
function money(value: string) {
  return /[1-9]/.test(value.split('.')[1]?.slice(2) ?? '') ? groupedDigits(value) : exact(value);
}

export function LossRows({
  data,
  base,
  currency,
  timezone,
  link,
  busy,
  mark,
}: {
  data: ReceiptLossReport;
  base: string;
  currency: string;
  timezone: string;
  link: boolean;
  busy: boolean;
  mark: (ids: string[]) => void;
}) {
  if (!data.eligible) return null;
  const unread = unreadLosses(data);
  return (
    <>
      <div className="ticket-customer-strip">
        <span>
          Records <b>{data.total}</b>
        </span>
        <span>
          Cost{' '}
          <b>
            {currency} {money(data.cost)}
          </b>
        </span>
        <span>
          Selling{' '}
          <b>
            {currency} {money(data.selling)}
          </b>
        </span>
        <span>
          Total loss{' '}
          <b>
            {currency} {money(data.loss)}
          </b>
        </span>
        {unread.length > 0 && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              mark(unread);
            }}
          >
            Mark page as read ({unread.length})
          </Button>
        )}
      </div>
      {data.items.length === 0 ? (
        <p className="ticket-inset muted">No below-cost sales on this page.</p>
      ) : (
        <div
          className="table-region"
          role="region"
          tabIndex={0}
          aria-label="Below-cost receipt alerts"
        >
          <table>
            <thead>
              <tr>
                <th>Entry date</th>
                <th>Receipt</th>
                <th>Source</th>
                <th>Staff</th>
                <th>Tickets</th>
                <th className="amount">Cost</th>
                <th className="amount">Selling</th>
                <th className="amount">Loss</th>
                <th>Recorded</th>
                <th>Alert</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((row) => (
                <tr key={row.id}>
                  <td>{accountingDay(row.day)}</td>
                  <td>
                    {link ? (
                      <WorkspaceLink
                        className="text-link mono"
                        href={base + '/ticketing/' + row.documentId}
                      >
                        {row.number}
                      </WorkspaceLink>
                    ) : (
                      row.number
                    )}
                  </td>
                  <td>{row.source || '—'}</td>
                  <td>{row.staff}</td>
                  <td>{row.tickets}</td>
                  <td className="amount">{money(row.cost)}</td>
                  <td className="amount">{money(row.selling)}</td>
                  <td className="amount">
                    <strong>{money(row.loss)}</strong>
                  </td>
                  <td>{eventTime(row.at, timezone)}</td>
                  <td>
                    {row.unread ? (
                      <Button
                        variant="outline"
                        disabled={busy}
                        aria-label={'Mark ' + row.number + ' as read'}
                        onClick={() => {
                          mark([row.id]);
                        }}
                      >
                        Mark as read
                      </Button>
                    ) : (
                      'Read'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Report({ base, initial }: { base: string; initial: Range }) {
  const { company, caps, scope, timezone, generation, refreshAfterChange } = useCompany();
  const [draft, change] = useState(initial);
  const [range, apply] = useState(initial);
  const [page, move] = useState(1);
  const report = useCompanyQuery<ReceiptLossReport>(receiptLossPath, {
    ...range,
    page: String(page),
  });
  const read = useMutation({
    retry: false,
    mutationFn: async (ids: string[]) => {
      const body = receiptLossReadSchema.parse({ ids });
      await erp<ReceiptLossReport>(
        generation,
        receiptLossPath,
        scope,
        {},
        { method: 'POST', body },
      );
      await refreshAfterChange(receiptLossPath);
    },
  });
  const valid = receiptLossQuerySchema.safeParse(draft).success;
  const data = report.data;
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const busy = read.isPending || report.isFetching;
  return (
    <div className="stack">
      <PageHeading
        title="Loss Sales Report"
        icon={<TrendingDown size={20} />}
        subtitle={company.legalName + ' · ' + company.baseCurrency}
        actions={
          <Button variant="outline" asChild>
            <WorkspaceLink href={base + '/ticket-dashboard'}>
              <ArrowLeft size={16} /> Ticket reporting
            </WorkspaceLink>
          </Button>
        }
      />
      <Panel title="Below-cost ticket sales" aside={<span className="muted">Owner only</span>}>
        <form
          className="report-filters"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || busy) return;
            if (page === 1 && range.from === draft.from && range.to === draft.to)
              void report.refetch();
            move(1);
            apply(draft);
          }}
        >
          <label>
            Entry date from
            <DateInput
              required
              value={draft.from}
              onChange={(e) => {
                change({ ...draft, from: e.target.value });
              }}
            />
          </label>
          <label>
            Entry date to
            <DateInput
              required
              value={draft.to}
              min={draft.from}
              aria-invalid={!valid}
              onChange={(e) => {
                change({ ...draft, to: e.target.value });
              }}
            />
            {!valid && (
              <span className="field-error" role="alert">
                Choose 1 to 366 consecutive days.
              </span>
            )}
          </label>
          <Button type="submit" disabled={busy || !valid}>
            Apply dates
          </Button>
        </form>
        <p className="ticket-inset muted">
          {accountingDay(range.from)} – {accountingDay(range.to)} · Totals cover all matching
          records. Marking an alert as read leaves the receipt unchanged.
        </p>
        {read.error && <Failure error={read.error} />}
        {report.error && <Failure error={report.error} />}
        {report.isPending && <Notice title="Loading below-cost sales" />}
        {data?.eligible === false && <Notice title="Company owner access required" />}
        {data?.eligible && (
          <>
            <LossRows
              data={data}
              base={base}
              currency={company.baseCurrency}
              timezone={timezone}
              link={allowsSection(caps.sectionAccess, '/ticketing')}
              busy={busy}
              mark={(ids) => {
                if (!busy) read.mutate(ids);
              }}
            />
            {(pages > 1 || page > 1) && (
              <div className="pagination">
                <Button
                  variant="outline"
                  disabled={busy || page === 1}
                  onClick={() => {
                    move(page - 1);
                  }}
                >
                  Previous
                </Button>
                <span>
                  Page {page} of {pages}
                </span>
                <Button
                  variant="outline"
                  disabled={busy || page >= pages}
                  onClick={() => {
                    move(page + 1);
                  }}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}

export function ReceiptLossPage({ base }: { base: string }) {
  const { timezone } = useCompany();
  const params = useSearchParams();
  const { enabled, owner, query } = useReceiptLossInbox();
  if (enabled && query.isPending) return <Notice title="Checking report access" />;
  if (enabled && query.error) return <Failure error={query.error} />;
  if (!owner) return <Notice title="Company owner access and All branches required" />;
  const initial = lossRange(params.get('from'), params.get('to'), localDay(timezone));
  return <Report key={initial.from + '/' + initial.to} base={base} initial={initial} />;
}
