'use client';

import { useState } from 'react';
import {
  allowsSection,
  type TicketDetail,
  type TicketDashboard,
  type TicketSaleRegister,
} from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { accountingDay, exact, localDay } from '@/shared/format';
import WorkspaceLink from '@/shared/workspace-link';
import { CreditAmount, useCredits } from './party-credits';
import { Failure, Panel } from '@/shared/ui';
import { ticketPath } from './ticketing-data';
import { currentFlight } from './receipt-service';

function Contact({ phone }: { phone?: string | null }) {
  if (!phone || !/^\+?[0-9 ().-]{5,35}$/.test(phone)) return null;
  const clean = phone.replace(/[^+\d]/g, '');
  return (
    <div className="actions">
      <a className="text-link" href={'tel:' + clean}>
        Call {phone}
      </a>
      {/^\+\d{7,15}$/.test(clean) && (
        <a
          className="text-link"
          href={'https://wa.me/' + clean.slice(1)}
          target="_blank"
          rel="noopener noreferrer"
        >
          WhatsApp
        </a>
      )}
    </div>
  );
}
function FollowUp({
  base,
  row,
  today,
}: {
  base: string;
  row: TicketSaleRegister['items'][number];
  today: string;
}) {
  const { caps } = useCompany();
  const source = useCompanyQuery<TicketDetail>(ticketPath + '/documents/' + row.id);
  const sale = source.data?.draft;
  if (source.error) return <Failure error={source.error} />;
  if (!source.data || sale?.kind !== 'sale') return <>Checking receipt…</>;
  if (!source.data.saleItem || !/[1-9]/.test(source.data.saleItem.remaining))
    return <>No outstanding payment</>;
  const detail = source.data;
  const departures = sale.lines
    .map((line) => currentFlight(detail, line.ticketNumber)?.travelDate ?? sale.travelDate)
    .sort();
  const departure =
    departures.find((date) => date >= today) ?? departures.at(-1) ?? sale.travelDate;
  const dayBefore = new Date(departure + 'T00:00:00Z');
  dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
  const suggested = dayBefore.toISOString().slice(0, 10);
  const target = suggested > today ? suggested : today;
  return (
    <div className="actions">
      <strong>
        {departure < today ? 'Departed' : departure === today ? 'Departs today' : 'Departure'} ·{' '}
        {accountingDay(departure)}
      </strong>
      <WorkspaceLink className="text-link" href={base + '/ticketing/' + row.id}>
        Open receipt
      </WorkspaceLink>
      {row.documentNumber &&
        allowsSection(caps.sectionAccess, '/calendar', 'create') &&
        !caps.roles.includes('external_auditor') && (
          <WorkspaceLink
            className="text-link"
            href={
              base +
              '/calendar?collection=' +
              encodeURIComponent(row.documentNumber) +
              '&callOn=' +
              target
            }
          >
            Schedule call · {accountingDay(target)}
          </WorkspaceLink>
        )}
      <small>Record the promised payment date and call outcome in the calendar task.</small>
    </div>
  );
}

export function CustomerDues({ base }: { base: string }) {
  const credits = useCredits();
  const positions = new Map(
    credits.data?.balances.map((b) => [b.partyId + b.branchId, b.available]),
  );
  const sources = new Map(credits.data?.open.map((b) => [b.id, b]));
  const { caps, timezone } = useCompany();
  const today = localDay(timezone);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState('');
  const list = useCompanyQuery<TicketSaleRegister>(
    ticketPath + '/sales-register',
    {},
    true,
    undefined,
    {
      partyKind: 'direct',
      status: 'posted',
      page: String(page),
      pageSize: '100',
      includeSnapshot: false,
    },
  );
  const report = useCompanyQuery<TicketDashboard>(
    ticketPath + '/reports/dashboard',
    { from: today, to: today, asOf: today },
    caps.permissions.includes('travel.reporting.read') &&
      allowsSection(caps.sectionAccess, '/ticket-dashboard', 'view'),
  );
  const dueDays = new Map(report.data?.due.map((d) => [d.documentId, d.dueDate]));
  const rows =
    list.data?.items.filter((row) => row.outstanding && /[1-9]/.test(row.outstanding)) ?? [];
  return (
    <Panel
      title="Walk-in dues"
      aside={
        <Button
          variant="outline"
          onClick={() => {
            void list.refetch();
            if (report.data) void report.refetch();
          }}
        >
          Refresh balances
        </Button>
      }
    >
      {list.error ? (
        <Failure error={list.error} />
      ) : !list.data ? (
        <div className="ticket-inset">Checking collections…</div>
      ) : (
        <>
          <div className="table-region">
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Phone</th>
                  <th>Receipt</th>
                  <th>Due date</th>
                  <th className="amount">Outstanding</th>
                  <th>Follow-up</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const day = dueDays.get(row.id);
                  const source = sources.get(row.id);
                  return (
                    <tr key={row.id}>
                      <td>{row.customer}</td>
                      <td>
                        <Contact phone={row.contactPhone} />
                        <Contact phone={row.secondaryPhone} />
                      </td>
                      <td>
                        <WorkspaceLink className="text-link" href={base + '/ticketing/' + row.id}>
                          {row.documentNumber}
                        </WorkspaceLink>
                      </td>
                      <td>{day ? (day < today ? 'Overdue · ' : '') + accountingDay(day) : '—'}</td>
                      <td className="amount">
                        <strong>
                          {row.currency} {exact(row.outstanding ?? '0')}
                        </strong>
                        {!credits.isError && source && (
                          <CreditAmount
                            base={base}
                            party={source.partyId}
                            amount={positions.get(source.partyId + source.branchId)}
                          />
                        )}
                      </td>
                      <td>
                        <Button
                          variant="outline"
                          aria-expanded={selected === row.id}
                          onClick={() => {
                            setSelected(selected === row.id ? '' : row.id);
                          }}
                        >
                          Follow up
                        </Button>
                        {selected === row.id && <FollowUp base={base} row={row} today={today} />}
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr>
                    <td colSpan={6}>
                      {list.data.items.some((row) => row.outstanding === null)
                        ? 'Balances restricted'
                        : 'No walk-in dues on this page'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {list.data.total > 100 && (
            <div className="actions panel-actions">
              <Button
                disabled={page === 1}
                onClick={() => {
                  setPage(page - 1);
                }}
              >
                Previous
              </Button>
              Receipts {String((page - 1) * 100 + 1)}–{Math.min(page * 100, list.data.total)} of{' '}
              {list.data.total}
              <Button
                disabled={page * 100 >= list.data.total}
                onClick={() => {
                  setPage(page + 1);
                }}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
