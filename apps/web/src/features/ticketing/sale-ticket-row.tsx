import { useFeePrice } from '@/shared/agency-fee-field';
import { memo, type ReactNode } from 'react';
import { Luggage, Printer, Trash2 } from 'lucide-react';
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
    (title) =>
      value.toUpperCase() === title.toUpperCase() ||
      value.toUpperCase().startsWith(title.toUpperCase() + ' '),
  );
  return { prefix: prefix ?? '', name: prefix ? value.slice(prefix.length).trimStart() : value };
}

export function hasPassengerName(value: string): boolean {
  return Boolean(passengerParts(value).name.trim());
}

interface Props {
  priceError?: string;
  priceSelected?: boolean;
  pickPrice?: (index: number) => void;
  manualFee?: string;
  onManualFee?: (index: number, fee?: string) => void;
  row: Line;
  sourceCell?: ReactNode;
  selector?: ReactNode;
  displayPrice?: string;
  displayCurrency?: string;
  index: number;
  canRemove: boolean;
  frozenPrices?: boolean;
  settledCost?: boolean;
  canEditPrefix: boolean;
  onChange: (index: number, patch: Partial<Line>) => void;
  onService?: (target: { passenger: number }) => void;
  onPrint: (index: number) => void;
  onRemove: (index: number) => void;
}

export const SaleTicketRow = memo(function SaleTicketRow({
  priceError,
  priceSelected,
  pickPrice,
  manualFee,
  onManualFee,
  row,
  selector,
  sourceCell,
  index,
  displayPrice,
  displayCurrency,
  canRemove,
  frozenPrices,
  settledCost,
  canEditPrefix,
  onChange,
  onService,
  onPrint,
  onRemove,
}: Props) {
  const change = (patch: Partial<Line>) => {
    onChange(index, patch);
  };
  const pricing = useFeePrice(
    { cost: row.cost, sell: row.sell },
    change,
    onManualFee
      ? {
          fee: manualFee,
          set: (fee) => {
            onManualFee(index, fee);
          },
        }
      : undefined,
  );
  const n = String(index + 1);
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
    <div
      role="row"
      className="sale-ticket-line"
      data-pricing-active={priceSelected}
      onFocus={() => pickPrice?.(index)}
      data-ticket-index={index}
    >
      <div role="cell" className="sale-ticket-serial">
        {selector}
        {pickPrice ? (
          <button
            type="button"
            className="text-link"
            aria-label={'Price ticket ' + n}
            onClick={() => {
              pickPrice(index);
            }}
          >
            {n}
          </button>
        ) : (
          n
        )}
      </div>
      <div role="cell" className="sale-ticket-type">
        <select
          aria-label={'Category ' + n}
          data-validation-field={'lines.' + String(index) + '.category'}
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
          {
            ticketNumber: true,
            caption: 'Ticket number',
            field: 'lines.' + String(index) + '.ticketNumber',
          },
        )}
      </div>
      {sourceCell}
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
          { caption: 'Passenger name', field: 'lines.' + String(index) + '.passenger' },
        )}
      </div>
      {displayCurrency && (
        <div role="cell">
          <label>
            {displayCurrency} price
            <input
              aria-label={displayCurrency + ' price ' + n}
              readOnly
              inputMode="decimal"
              value={displayPrice === undefined ? '' : exact(displayPrice)}
              placeholder="—"
            />
          </label>
        </div>
      )}
      <div role="cell">
        {input(
          'Supplier cost ' + n,
          row.cost,
          (v) => {
            pricing.change('cost', v);
          },
          {
            money: true,
            readOnly: frozenPrices === true || settledCost,
            caption: 'Cost',
            field: 'lines.' + String(index) + '.cost',
          },
        )}
      </div>
      <div role="cell">
        {input(
          'Selling amount ' + n,
          row.sell,
          (v) => {
            pricing.change('sell', v);
          },
          {
            money: true,
            readOnly: frozenPrices,
            caption: 'Sell price',
            field: 'lines.' + String(index) + '.sell',
          },
        )}
        {priceError && (
          <small role="alert" className="field-error">
            {priceError}
          </small>
        )}
      </div>
      <div role="cell">
        <div className="sale-ticket-row-actions">
          {onService && (
            <Button
              type="button"
              aria-haspopup="dialog"
              variant="ghost"
              title="Add ancillary"
              aria-label={'Add ancillary for passenger ' + n}
              onClick={() => {
                onService({ passenger: index });
              }}
            >
              <Luggage size={15} aria-hidden />
              {row.ancillaries?.length}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            title="Delete ticket"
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
            title="Print ticket"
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
  );
});
