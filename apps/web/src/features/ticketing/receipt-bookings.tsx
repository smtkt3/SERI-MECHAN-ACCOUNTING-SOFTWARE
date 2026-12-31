'use client';
import type { TicketSaleDraft, TicketSaleView, TicketReceiptOptions } from '@erp/contracts';
import { receiptRoute } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { SearchSelect } from '@/shared/search-select';
import { Copy } from 'lucide-react';
import { input } from './entry-field';
import {
  CarrierField,
  RouteFields,
  sourceChoices,
  type itineraryOptions,
} from './receipt-itinerary';
import { addSource, changeBookingJourney, copyFirstJourney, extraCarrier } from './ticket-sources';
import { ticketLimit } from './ticket-count';
import './receipt-bookings.css';
type Booking = NonNullable<TicketSaleDraft['extraBookings']>[number];
type Row = TicketSaleDraft['lines'][number];
import { passengerCount } from './receipt-a5-data';
export { passengerCount };
export function bookingFor(sale: TicketSaleView, line: { bookingIndex?: number }) {
  return sale.extraBookings?.[(line.bookingIndex ?? 0) - 1] ?? sale;
}
export function focusNewSource() {
  requestAnimationFrame(() => {
    const control = document.querySelector<HTMLInputElement>(
      '.booking-sections fieldset:last-child input[role="combobox"]',
    );
    control?.focus();
  });
}
export function BookingSections({
  sale,
  set,
  options,
  itinerary,
  primaryCarrier,
  pending,
  blank,
  selectPage,
  locked,
  issuer,
  resetSelection,
}: {
  sale: TicketSaleDraft;
  set: (value: TicketSaleDraft) => void;
  options?: TicketReceiptOptions;
  itinerary: ReturnType<typeof itineraryOptions>;
  primaryCarrier: string;
  pending: boolean;
  blank: () => Row;
  selectPage: (n: number) => void;
  locked: boolean;
  resetSelection?: () => void;
  issuer: (ticket: string, carrier: string) => string;
}) {
  const groups = sale.extraBookings ?? [];
  const limit = ticketLimit(sale.bookingType === 'GROUP');
  const remaining = limit - sale.lines.length;
  function update(index: number, patch: Partial<Booking>) {
    set({
      ...sale,
      extraBookings: groups.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
    });
  }
  const canCopyJourney = Boolean(
    receiptRoute(sale.sector, primaryCarrier).sector && primaryCarrier && sale.travelDate,
  );
  function remove(index: number) {
    const target = index + 1;
    if (sale.lines.some((l) => l.bookingIndex === target)) return;
    resetSelection?.();
    const remaining = groups.filter((_, i) => i !== index);
    set({
      ...sale,
      extraBookings: remaining.length ? remaining : undefined,
      lines: sale.lines.map((l) =>
        l.bookingIndex && l.bookingIndex > target ? { ...l, bookingIndex: l.bookingIndex - 1 } : l,
      ),
    });
  }
  function copy(index: number, carrier: string) {
    const seen = new Set(
      sale.lines.filter((l) => l.bookingIndex === index).map((l) => l.passengerKey),
    );
    const copies: Row[] = [];
    const lines = sale.lines.map((l) => {
      if (
        (l.bookingIndex ?? 0) !== index - 1 ||
        !l.passenger.trim() ||
        (l.passengerKey && seen.has(l.passengerKey))
      )
        return l;
      const passengerKey = l.passengerKey ?? crypto.randomUUID();
      copies.push({
        ...blank(),
        passenger: l.passenger,
        category: l.category,
        passengerKey,
        carrier,
        bookingIndex: index,
      });
      return { ...l, passengerKey };
    });
    if (copies.length && copies.length <= remaining) {
      selectPage(lines.length);
      set({ ...sale, lines: [...lines, ...copies] });
    }
  }
  return (
    <div className="booking-sections">
      <div className="booking-bar">
        <b>
          {locked && 'Original booking details · '}
          {groups.length
            ? 'Booking 1 · ' +
              (sale.purchaseSource || 'Select source') +
              ' · ' +
              (sale.pnr || 'PNR')
            : 'Multiple sources'}
        </b>
        <span>{groups.length ? String(groups.length + 1) + ' bookings · One receipt' : null}</span>
        {!locked && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              set(addSource(sale));
              focusNewSource();
            }}
          >
            + Add source
          </Button>
        )}
      </div>
      {groups.map((part, i) => {
        const index = i + 1;
        const rows = sale.lines.filter((l) => l.bookingIndex === index);
        const carrier = extraCarrier(part, rows[0]?.carrier);
        const sequence = index + 1;
        const savedSource = part.sourceId && !options?.sources.some((s) => s.id === part.sourceId);
        const linkedCarrier = itinerary.routes.find((entry) => entry.id === part.routeId)?.carrier;
        const copyCount = sale.lines.filter(
          (l) =>
            (l.bookingIndex ?? 0) === i &&
            l.passenger.trim() &&
            (!l.passengerKey || !rows.some((r) => r.passengerKey === l.passengerKey)),
        ).length;
        const canCopy = copyCount > 0 && copyCount <= remaining;
        return (
          <fieldset key={index} disabled={locked}>
            <legend>
              Booking {index + 1} · {rows.length} {rows.length === 1 ? 'ticket' : 'tickets'}
            </legend>
            <div className="booking-grid">
              <SearchSelect
                label={locked ? 'Original source' : 'Source *'}
                validationField={'extraBookings.' + String(i) + '.sourceId'}
                ariaLabel={'Source for booking ' + String(sequence)}
                placeholder="Select source"
                searchHint="Search by source name"
                value={part.sourceId}
                pending={pending}
                disabled={locked}
                options={sourceChoices(
                  savedSource
                    ? [
                        { id: part.sourceId, code: 'Saved', name: part.purchaseSource },
                        ...(options?.sources ?? []),
                      ]
                    : (options?.sources ?? []),
                )}
                onSelect={(sourceId) => {
                  const selected = options?.sources.find((s) => s.id === sourceId);
                  update(i, { sourceId, purchaseSource: selected?.name ?? '' });
                }}
              />
              <RouteFields
                booking={sequence}
                journey={part}
                options={itinerary}
                locked={locked}
                pending={pending}
                onChange={(fields, code) => {
                  set(changeBookingJourney(sale, index, fields, code ?? carrier, issuer));
                }}
              />
              <CarrierField
                booking={sequence}
                options={itinerary}
                locked={locked || Boolean(linkedCarrier)}
                pending={pending}
                value={carrier}
                onSelect={(code) => {
                  set(changeBookingJourney(sale, index, part, code, issuer));
                }}
              />
              {input(
                'PNR for booking ' + String(sequence),
                part.pnr,
                (pnr) => {
                  update(i, { pnr });
                },
                {
                  caption: 'PNR *',
                  field: 'extraBookings.' + String(i) + '.pnr',
                  readOnly: locked,
                },
              )}
              {input(
                'Travel date for booking ' + String(sequence),
                part.travelDate,
                (travelDate) => {
                  update(i, { travelDate });
                },
                {
                  date: true,
                  caption: 'Travel date *',
                  field: 'extraBookings.' + String(i) + '.travelDate',
                  readOnly: locked,
                },
              )}
            </div>
            {!locked && (
              <div className="booking-bar">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canCopyJourney}
                  title="Copy route, sector, carrier and travel date only"
                  onClick={() => {
                    set(copyFirstJourney(sale, index, primaryCarrier, issuer));
                  }}
                >
                  <Copy size={14} aria-hidden />
                  Same as Booking 1
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canCopy}
                  title={
                    copyCount > remaining
                      ? 'Copying these passengers would exceed ' + String(limit) + ' tickets.'
                      : undefined
                  }
                  onClick={() => {
                    copy(index, carrier);
                  }}
                >
                  Copy passengers from booking {index}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={remaining <= 0}
                  onClick={() => {
                    selectPage(sale.lines.length);
                    set({
                      ...sale,
                      lines: [...sale.lines, { ...blank(), bookingIndex: index, carrier }],
                    });
                  }}
                >
                  Add ticket to booking {index + 1}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={rows.length > 0}
                  title={
                    rows.length
                      ? 'Reassign or delete this booking’s tickets before removing the source.'
                      : undefined
                  }
                  onClick={() => {
                    remove(i);
                  }}
                >
                  Remove source
                </Button>
              </div>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
