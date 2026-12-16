import { memo } from 'react';
import { accountingDay, taka } from './edition';
import type { TicketSaleRegister } from '@erp/contracts';

type Sale = TicketSaleRegister['items'][number];
const displayMoney = (value: string | null, currency: string) =>
  value === null ? '—' : currency === 'BDT' ? taka(value) : '—';
const saleNumber = (sale: Sale) => sale.documentNumber ?? 'Draft ' + sale.id.slice(-6);
const summarize = (values: (string | null)[]) => {
  const unique = [...new Set(values.filter(Boolean))];
  return unique.length
    ? unique.slice(0, 2).join(', ') + (unique.length > 2 ? ' +' + String(unique.length - 2) : '')
    : '—';
};

export const SaleRows = memo(function SaleRows({
  open,
  rows,
}: {
  open: (id: string) => void;
  rows: Sale[];
}) {
  return (
    <table aria-label="Sale receipts">
      <thead>
        <tr>
          <th scope="col">Receipt no.</th>
          <th scope="col">Entry date</th>
          <th scope="col">Agent / customer</th>
          {<th scope="col">Contact</th>}
          <th scope="col">Sector</th>
          <th scope="col">Carrier</th>
          <th scope="col">Source</th>
          <th scope="col">PNR</th>
          <th scope="col">Flight</th>
          <th scope="col">Ticket count</th>
          <th scope="col">Tickets</th>
          {
            <th scope="col" className="amount">
              Costing
            </th>
          }
          <th scope="col" className="amount">
            Selling
          </th>
          <th scope="col" className="amount">
            Collected
          </th>
          <th scope="col" className="amount">
            Balance
          </th>
          <th scope="col">Entered by</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td>
              <button
                type="button"
                className="plain mono"
                onClick={() => {
                  open(row.id);
                }}
              >
                {saleNumber(row)}
              </button>
            </td>
            <td>{accountingDay(row.accountingDate)}</td>
            <td>{row.customer}</td>
            {<td>{row.contactPhone ?? '—'}</td>}
            <td>{row.sector}</td>
            <td>{summarize(row.tickets.map((line) => line.carrier))}</td>
            <td>{row.source}</td>
            <td className="mono">{row.pnr}</td>
            <td>{summarize(row.tickets.map((line) => line.flight))}</td>
            <td>{row.tickets.length}</td>
            <td className="mono">{summarize(row.tickets.map((line) => line.number))}</td>
            {<td className="amount">{displayMoney(row.cost, row.currency)}</td>}
            <td className="amount">{displayMoney(row.selling, row.currency)}</td>
            <td className="amount">{displayMoney(row.collected, row.currency)}</td>
            <td className="amount">{displayMoney(row.outstanding, row.currency)}</td>
            <td>{row.preparedBy ?? '—'}</td>
            <td>
              <span className="tag">Submitted</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
});

export const TicketRows = memo(function TicketRows({
  open,
  rows,
}: {
  open: (id: string) => void;
  rows: Sale[];
}) {
  return (
    <table aria-label="Receipt ticket details">
      <thead>
        <tr>
          <th scope="col">Receipt no.</th>
          <th scope="col">Entry date</th>
          <th scope="col">Agent / customer</th>
          <th scope="col">Ticket number</th>
          <th scope="col">Type</th>
          <th scope="col">PNR</th>
          <th scope="col">Carrier</th>
          <th scope="col">Flight</th>
          <th scope="col">Source</th>
          {
            <th scope="col" className="amount">
              Costing
            </th>
          }
          <th scope="col" className="amount">
            Selling
          </th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {rows.flatMap((row) =>
          row.tickets.map((ticket, index) => (
            <tr key={row.id + '-' + String(index)}>
              <td>
                <button
                  type="button"
                  className="plain mono"
                  onClick={() => {
                    open(row.id);
                  }}
                >
                  {saleNumber(row)}
                </button>
              </td>
              <td>{accountingDay(row.accountingDate)}</td>
              <td>{row.customer}</td>
              <td className="mono">{ticket.number}</td>
              <td className="sale-register-category">{ticket.category}</td>
              <td className="mono">{row.pnr}</td>
              <td>{ticket.carrier}</td>
              <td>{ticket.flight ?? '—'}</td>
              <td>{row.source}</td>
              {<td className="amount">{displayMoney(ticket.cost, row.currency)}</td>}
              <td className="amount">{displayMoney(ticket.sell, row.currency)}</td>
              <td>
                <span className="tag">Submitted</span>
              </td>
            </tr>
          )),
        )}
      </tbody>
    </table>
  );
});
