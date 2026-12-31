import './receipt-mask.css';
import { useCreditIndex } from './party-credits';
import { positive, creditLink } from './credit-impact';
import { memo, type ReactNode } from 'react';
import { Button } from '@erp/ui/button';
import WorkspaceLink from '@/shared/workspace-link';
import { Status } from '@/shared/ui';
import { accountingDay, exact } from '@/shared/format';
import type { TicketSaleRegister } from '@erp/contracts';

type Sale = TicketSaleRegister['items'][number];
const displayMoney = (value: string | null, currency: string) =>
  value === null ? '—' : currency + ' ' + exact(value);
const saleNumber = (sale: Sale) => sale.documentNumber ?? 'Draft ' + sale.id.slice(-6);
const summarize = (values: (string | null)[]) => {
  const unique = [...new Set(values.filter(Boolean))];
  return unique.length
    ? unique.slice(0, 2).join(', ') + (unique.length > 2 ? ' +' + String(unique.length - 2) : '')
    : '—';
};

export const registerOrder = {
  list: [
    'date',
    'customer',
    'bookingType',
    'contact',
    'sector',
    'carrier',
    'source',
    'pnr',
    'flight',
    'count',
    'tickets',
    'cost',
    'selling',
    'collected',
    'balance',
    'preparer',
    'status',
  ],
  details: [
    'date',
    'customer',
    'bookingType',
    'number',
    'type',
    'pnr',
    'carrier',
    'flight',
    'source',
    'cost',
    'selling',
    'status',
  ],
} as const;

export type RegisterMode = keyof typeof registerOrder;
export type RegisterColumn = (typeof registerOrder)[RegisterMode][number];
type Ticket = Sale['tickets'][number];

interface Column {
  label: string;
  className?: string;
  render: (row: Sale, ticket?: Ticket) => ReactNode;
}

const columns: Record<RegisterColumn, Column> = {
  date: { label: 'Entry date', render: (row) => accountingDay(row.accountingDate) },
  customer: { label: 'Agent / customer', render: (row) => row.customer },
  bookingType: {
    label: 'Booking',
    render: (row) =>
      row.bookingType === 'GROUP' ? (row.groupName ?? 'Group') : (row.bookingType ?? '—'),
  },
  contact: {
    label: 'Contact',
    render: (row) => [row.contactPhone, row.secondaryPhone].filter(Boolean).join(' · ') || '—',
  },
  sector: { label: 'Sector', render: (row) => row.sector },
  carrier: {
    label: 'Carrier',
    render: (row, ticket) =>
      ticket ? ticket.carrier : summarize(row.tickets.map((line) => line.carrier)),
  },
  source: { label: 'Source', render: (row) => row.source },
  pnr: { label: 'PNR', className: 'mono', render: (row) => row.pnr },
  flight: {
    label: 'Flight',
    render: (row, ticket) =>
      ticket ? (ticket.flight ?? '—') : summarize(row.tickets.map((line) => line.flight)),
  },
  count: { label: 'Ticket count', render: (row) => row.tickets.length },
  tickets: {
    label: 'Tickets',
    className: 'mono',
    render: (row) => summarize(row.tickets.map((line) => line.number)),
  },
  number: { label: 'Ticket number', className: 'mono', render: (_, ticket) => ticket?.number },
  type: {
    label: 'Type',
    className: 'sale-register-category',
    render: (_, ticket) => ticket?.category,
  },
  cost: {
    label: 'Costing',
    className: 'amount',
    render: (row, ticket) => displayMoney(ticket ? ticket.cost : row.cost, row.currency),
  },
  selling: {
    label: 'Selling',
    className: 'amount',
    render: (row, ticket) => displayMoney(ticket ? ticket.sell : row.selling, row.currency),
  },
  collected: {
    label: 'Collected',
    className: 'amount',
    render: (row) => displayMoney(row.collected, row.currency),
  },
  balance: {
    label: 'Balance',
    className: 'amount',
    render: (row) => displayMoney(row.outstanding, row.currency),
  },
  preparer: { label: 'Entered by', render: (row) => row.preparedBy ?? '—' },
  status: {
    label: 'Status',
    render: (row, ticket) => (
      <Status
        value={
          !ticket && row.documentNumber && row.status === 'draft'
            ? 'Pending accounting'
            : row.status
        }
      />
    ),
  },
};

interface Layout {
  mode: RegisterMode;
  canCost: boolean;
  canReadMaster: boolean;
  hidden: readonly RegisterColumn[];
}

// Permissions apply before preferences, including during printing.
function permittedColumns({ mode, canCost, canReadMaster }: Layout) {
  return registerOrder[mode].filter(
    (key) => (key !== 'contact' || canReadMaster) && (key !== 'cost' || canCost),
  );
}

export function RegisterColumns({
  onChange,
  ...layout
}: Layout & { onChange: (next: RegisterColumn[]) => void }) {
  const { hidden, mode } = layout;
  const allowed = permittedColumns(layout);
  return (
    <fieldset
      className="register-columns"
      onChange={(event) => {
        event.stopPropagation();
      }}
    >
      <legend>{mode === 'list' ? 'Receipt columns' : 'Ticket detail columns'}</legend>
      <div>
        {allowed.map((key) => (
          <label key={key}>
            <input
              type="checkbox"
              aria-label={'Show ' + columns[key].label + ' column'}
              checked={!hidden.includes(key)}
              onChange={(event) => {
                onChange(
                  event.target.checked ? hidden.filter((id) => id !== key) : [...hidden, key],
                );
              }}
            />
            {columns[key].label}
          </label>
        ))}
      </div>
      <Button
        variant="ghost"
        disabled={!allowed.some((key) => hidden.includes(key))}
        onClick={() => {
          onChange([]);
        }}
      >
        Show all columns
      </Button>
    </fieldset>
  );
}

export const ReceiptRegisterTable = memo(function ReceiptRegisterTable({
  base,
  rows,
  ...layout
}: Layout & { base: string; rows: Sale[] }) {
  const credits = useCreditIndex(rows.length > 0);
  const cells = permittedColumns(layout).map((key) => {
    const column = columns[key];
    // Only the screen hides columns. The receipt link stays visible in every layout.
    const omitted = layout.hidden.includes(key) ? 'register-hidden' : '';
    return {
      ...column,
      key,
      heading: [column.className === 'amount' && 'amount', omitted].filter(Boolean).join(' '),
      cell: [column.className, omitted].filter(Boolean).join(' '),
    };
  });

  function receiptRow(row: Sale, ticket?: Ticket, index?: number) {
    const movement = credits.sales.get(row.id);
    return (
      <tr key={index === undefined ? row.id : row.id + '-' + String(index)}>
        <td>
          <WorkspaceLink className="text-link mono" href={base + '/ticketing/' + row.id}>
            {saleNumber(row)}
          </WorkspaceLink>
        </td>
        {cells.map((column) => (
          <td key={column.key} className={column.cell}>
            {['tickets', 'pnr', 'number'].includes(column.key) &&
            (row.status !== 'posted' || !row.outstanding || /[1-9]/.test(row.outstanding)) ? (
              <span className="receipt-screen-only">{column.render(row, ticket)}</span>
            ) : (
              column.render(row, ticket)
            )}
            {column.key === 'balance' && movement && row.outstanding !== null && (
              <WorkspaceLink
                className="credit-inline"
                href={creditLink(base, movement.partyId, movement.branchId)}
              >
                {positive(movement.added) && <span>Credit added {exact(movement.added)}</span>}
                {positive(movement.used) && <span> Credit used {exact(movement.used)}</span>}
                {positive(movement.reserved) && <span> Reserved {exact(movement.reserved)}</span>}
                {positive(movement.moved) && (
                  <span> Applied elsewhere {exact(movement.moved)}</span>
                )}
                {positive(movement.returned) && <span> Returned {exact(movement.returned)}</span>}
                {positive(movement.recovered) && (
                  <span> Recovered {exact(movement.recovered)}</span>
                )}
              </WorkspaceLink>
            )}
          </td>
        ))}
      </tr>
    );
  }

  return (
    <table aria-label={layout.mode === 'list' ? 'Sale receipts' : 'Receipt ticket details'}>
      <thead>
        <tr>
          <th scope="col">Receipt no.</th>
          {cells.map((column) => (
            <th key={column.key} scope="col" className={column.heading}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {layout.mode === 'list'
          ? rows.map((row) => receiptRow(row))
          : rows.flatMap((row) => row.tickets.map((ticket, i) => receiptRow(row, ticket, i)))}
      </tbody>
    </table>
  );
});
