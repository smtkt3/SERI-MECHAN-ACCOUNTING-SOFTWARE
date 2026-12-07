import { memo, useId } from 'react';
import { ChevronDown, ChevronUp, Printer, Trash2 } from 'lucide-react';
import { Button } from '@erp/ui/button';
import { ticketSaleDraftSchema, type TicketSaleDraft } from '@erp/contracts';
import { exact } from '@/shared/format';
import { input } from './entry-field';

type Line = TicketSaleDraft['lines'][number];
const printableTicket = ticketSaleDraftSchema.shape.lines.element.pick({
  passenger: true,
  ticketNumber: true,
});

const passengerPrefixes = ['Mr.', 'Mrs.', 'Ms.', 'Miss', 'Master', 'Dr.'] as const;

function passengerParts(value: string) {
  const prefix = passengerPrefixes.find(
    (title) => value === title || value.startsWith(title + ' '),
  );
  return { prefix: prefix ?? '', name: prefix ? value.slice(prefix.length).trimStart() : value };
}

export function hasPassengerName(value: string): boolean {
  return Boolean(passengerParts(value).name.trim());
}

interface Props {
  row: Line;
  bdtPrice?: string;
  index: number;
  canRemove: boolean;
  expanded: boolean;
  canEditPrefix: boolean;
  onChange: (index: number, patch: Partial<Line>) => void;
  onPrint: (index: number) => void;
  onRemove: (index: number) => void;
  onToggleDetails: (index: number) => void;
}

export const SaleTicketRow = memo(function SaleTicketRow({
  row,
  index,
  bdtPrice,
  canRemove,
  expanded,
  canEditPrefix,
  onChange,
  onPrint,
  onRemove,
  onToggleDetails,
}: Props) {
  const detailsId = useId();
  const change = (patch: Partial<Line>) => {
    onChange(index, patch);
  };
  const n = String(index + 1);
  const detailsLabel = 'Accounting details for ticket ' + n;
  const passenger = canEditPrefix
    ? passengerParts(row.passenger)
    : { prefix: '', name: row.passenger };
  const updatePassenger = (prefix: string, name: string) => {
    change({ passenger: prefix ? prefix + ' ' + name : name });
  };
  const canPrint =
    Boolean(passenger.name.trim()) &&
    printableTicket.safeParse({
      passenger: row.passenger,
      ticketNumber: row.ticketNumber,
    }).success;
  return (
    <>
      <div role="row" className="sale-ticket-line" data-ticket-index={index}>
        <div role="cell" className="sale-ticket-serial">
          {n}
        </div>
        <div role="cell" className="sale-ticket-type">
          <select
            aria-label={'Category ' + n}
            value={row.category}
            onChange={(event) => {
              change({ category: event.target.value as Line['category'] });
            }}
          >
            <option value="adult">Adult</option>
            <option value="child">Child</option>
            <option value="infant">Infant</option>
          </select>
        </div>
        <div role="cell">
          {input(
            'Ticket number ' + n,
            row.ticketNumber,
            (v) => {
              change({ ticketNumber: v });
            },
            { ticketNumber: true, caption: 'Ticket number' },
          )}
        </div>
        <div role="cell" className="sale-ticket-prefix">
          <select
            aria-label={'Prefix ' + n}
            value={passenger.prefix}
            disabled={!canEditPrefix}
            onChange={(event) => {
              updatePassenger(event.target.value, passenger.name);
            }}
          >
            <option value="">None</option>
            {passengerPrefixes.map((prefix) => (
              <option key={prefix} value={prefix}>
                {prefix}
              </option>
            ))}
          </select>
        </div>
        <div role="cell">
          {input(
            'Passenger ' + n,
            passenger.name,
            (name) => {
              updatePassenger(passenger.prefix, name);
            },
            { caption: 'Passenger name' },
          )}
        </div>
        <div role="cell">
          <label>
            BDT price
            <input
              aria-label={'BDT price ' + n}
              readOnly
              inputMode="decimal"
              value={bdtPrice === undefined ? '' : exact(bdtPrice)}
              placeholder="\u2014"
            />
          </label>
        </div>
        <div role="cell">
          {input(
            'Supplier cost ' + n,
            row.cost,
            (v) => {
              change({ cost: v });
            },
            { money: true, caption: 'Cost' },
          )}
        </div>
        <div role="cell">
          {input(
            'Selling amount ' + n,
            row.sell,
            (v) => {
              change({ sell: v });
            },
            { money: true, caption: 'Sell price' },
          )}
        </div>
        <div role="cell">
          <div className="sale-ticket-row-actions">
            <Button
              type="button"
              variant="ghost"
              aria-label={detailsLabel}
              title={detailsLabel}
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => {
                onToggleDetails(index);
              }}
            >
              {expanded ? (
                <ChevronUp size={15} aria-hidden />
              ) : (
                <ChevronDown size={15} aria-hidden />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-label={'Remove ticket ' + n}
              disabled={!canRemove}
              onClick={() => {
                onRemove(index);
              }}
            >
              <Trash2 size={15} aria-hidden /> Delete
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-label={'Print ticket ' + n}
              disabled={!canPrint}
              onClick={() => {
                onPrint(index);
              }}
            >
              <Printer size={15} aria-hidden /> Print
            </Button>
          </div>
        </div>
      </div>
      <div
        role="row"
        className="sale-ticket-accounting-row"
        id={detailsId}
        data-ticket-index={index}
        hidden={!expanded}
      >
        <div role="cell" aria-colspan={9}>
          <fieldset className="sale-ticket-accounting-fields">
            <legend className="sr-only">{detailsLabel}</legend>
            {input('Issuer ' + n, row.issuer, (v) => {
              change({ issuer: v.toUpperCase() });
            })}
            {input('Carrier ' + n, row.carrier, (v) => {
              change({ carrier: v.toUpperCase() });
            })}
            {input('Flight ' + n, row.flight ?? '', (v) => {
              change({ flight: v || undefined });
            })}
            {input(
              'Supplier tax ' + n,
              row.supplierTax,
              (v) => {
                change({ supplierTax: v });
              },
              { money: true },
            )}
          </fieldset>
        </div>
      </div>
    </>
  );
});
