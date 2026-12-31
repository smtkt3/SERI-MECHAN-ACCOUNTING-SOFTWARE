'use client';
import { edition } from '@/shared/edition';

import type { TicketIssuanceSummary } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useState } from 'react';
import { useCompany, useCompanyQuery } from '@/entities/company-session';
import { DateInput } from '@/shared/date-input';
import { accountingDay } from '@/shared/format';
import { Failure } from '@/shared/ui';
import { TicketIssuanceTables } from './ticket-issuance-tables';
import { ticketPath } from './ticketing-data';

export function DashboardTicketSummary({ today }: { today: string }) {
  const activeBranch = useCompany().caps.branchView?.id;
  const [branch, setBranch] = useState(activeBranch ?? '');
  const [bookingType, setBookingType] = useState('');
  const [date, setDate] = useState(today);
  const [selected, setSelected] = useState(today);
  const report = useCompanyQuery<TicketIssuanceSummary>(ticketPath + '/reports/ticket-issuance', {
    date: selected,
    ...(bookingType ? { bookingType } : {}),
    ...(branch ? { branch } : {}),
  });
  const data = report.error ? undefined : report.data;

  return (
    <div className="stack">
      <form
        className="report-filters"
        onSubmit={(event) => {
          event.preventDefault();
          if (selected === date) void report.refetch();
          else setSelected(date);
        }}
      >
        <label>
          Issue date
          <DateInput
            type="date"
            required
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
            }}
          />
        </label>
        <label>
          Booking type
          <select
            value={bookingType}
            onChange={(e) => {
              setBookingType(e.target.value);
            }}
          >
            <option value="">All bookings</option>
            <option value="FIT">FIT</option>
            <option value="GROUP">Group</option>
            <option value="unclassified">Unclassified</option>
          </select>
        </label>
        <label>
          Issuing branch
          <select
            disabled={!!activeBranch}
            value={branch}
            onChange={(event) => {
              setBranch(event.target.value);
            }}
          >
            {!activeBranch && <option value="">All branches</option>}
            {data?.branches.map((item) => (
              <option key={item.id} value={item.id}>
                {item.code} - {item.name}
              </option>
            ))}
            {!activeBranch && <option value="unassigned">Unassigned</option>}
          </select>
        </label>
        <Button type="submit">Show tickets</Button>
      </form>
      {report.isFetching && (
        <div role="status" className="route-progress">
          Loading ticket summary…
        </div>
      )}
      {report.error && <Failure error={report.error} />}
      {data && (
        <>
          <div className="panel panel-actions actions issuance-total">
            <strong>{data.total.toLocaleString(edition.locale)} tickets issued</strong>
            {data.bookings && (
              <span>
                FIT {data.bookings.FIT} · Group {data.bookings.GROUP}
                {data.bookings.unclassified > 0 &&
                  ' · Unclassified ' + String(data.bookings.unclassified)}
              </span>
            )}
            <span className="muted">{accountingDay(data.date)}</span>
          </div>
          <TicketIssuanceTables data={data} />
          <p className="muted">
            Counts use posted ticket records and their issue dates. Agent totals use the billed B2B
            agent. Staff totals use the issuing staff recorded on the sale.
          </p>
        </>
      )}
    </div>
  );
}
