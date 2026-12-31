import type { TicketLookups, TicketSaleDraft } from '@erp/contracts';
import { receiptRoute } from '@erp/contracts';
import { Button } from '@erp/ui/button';
import { useState } from 'react';
import { exact } from '@/shared/format';
import { Panel } from '@/shared/ui';
import { totalMoney } from './ticketing-data';

type Line = TicketSaleDraft['lines'][number];
type Booking = NonNullable<TicketSaleDraft['extraBookings']>[number];

type Issuer = (ticket: string, carrier: string) => string;

export function extraCarrier(part: Pick<Booking, 'route'>, fallback = '') {
  // A manual carrier can be chosen before the sector is complete.
  return part.route?.match(/-([A-Z0-9]{2,3})$/)?.[1] ?? fallback;
}

export function changeBookingJourney(
  sale: TicketSaleDraft,
  index: number,
  fields: Pick<Booking, 'sector' | 'routeId'> & { travelDate?: string },
  code: string,
  issuer: Issuer,
): TicketSaleDraft {
  const current = sale.extraBookings?.[index - 1];
  if (!current) return sale;
  const path = receiptRoute(fields.sector, code);
  const route = path.sector ? path.route : code ? '-' + code : undefined;
  const next: Booking = {
    ...current,
    sector: fields.sector,
    routeId: fields.routeId,
    route,
    travelDate: fields.travelDate ?? current.travelDate,
  };
  return {
    ...sale,
    extraBookings: sale.extraBookings?.map((part, i) => (i === index - 1 ? next : part)),
    lines: sale.lines.map((line) =>
      line.bookingIndex === index && line.carrier !== code
        ? { ...line, carrier: code, issuer: issuer(line.ticketNumber, code) }
        : line,
    ),
  };
}

export function copyFirstJourney(
  sale: TicketSaleDraft,
  index: number,
  carrier: string,
  issuer: Issuer,
) {
  const path = receiptRoute(sale.sector, carrier);
  if (!path.sector || !carrier || !sale.travelDate) return sale;
  return changeBookingJourney(
    sale,
    index,
    { routeId: sale.routeId, sector: path.sector, travelDate: sale.travelDate },
    carrier,
    issuer,
  );
}

export function addSource(sale: TicketSaleDraft): TicketSaleDraft {
  return {
    ...sale,
    extraBookings: [
      ...(sale.extraBookings ?? []),
      {
        sourceId: '',
        purchaseSource: '',
        sector: '',
        pnr: '',
        travelDate: sale.travelDate,
      },
    ],
  };
}

// The first wire row identifies the primary booking. Move the entire ticket
// (including its services) only after validating the original screen positions.
export function primaryTicketFirst<T extends { bookingIndex?: number }>(lines: T[]) {
  const index = lines.findIndex((line) => !line.bookingIndex);
  if (index <= 0) return lines;
  return [...lines.slice(index, index + 1), ...lines.slice(0, index), ...lines.slice(index + 1)];
}

export function assignTickets(
  sale: TicketSaleDraft,
  selected: ReadonlySet<number>,
  target: number,
  primaryCarrier: string,
  issuer: (ticket: string, carrier: string) => string,
): TicketSaleDraft | string {
  const groups = [sale, ...(sale.extraBookings ?? [])];
  const booking = groups[target];
  if (!booking?.sourceId || !selected.size) return 'Choose a source for the selected tickets.';
  const carrier =
    target === 0
      ? primaryCarrier
      : extraCarrier(booking, sale.lines.find((ticket) => ticket.bookingIndex === target)?.carrier);
  const identities = new Set<string>();
  const lines = sale.lines.map((line, i) => {
    if (!selected.has(i) || (line.bookingIndex ?? 0) === target) return line;
    return {
      ...line,
      bookingIndex: target || undefined,
      carrier,
      issuer: issuer(line.ticketNumber, carrier),
    };
  });
  for (const line of lines) {
    if ((line.bookingIndex ?? 0) !== target || !line.passengerKey) continue;
    if (identities.has(line.passengerKey))
      return 'This passenger already has a ticket in that booking. Choose another booking.';
    identities.add(line.passengerKey);
  }
  return { ...sale, lines };
}

function reviewKey(sale: TicketSaleDraft) {
  return JSON.stringify([
    [sale, ...(sale.extraBookings ?? [])].map((b) => [
      b.sourceId,
      b.pnr,
      b.sector,
      b.travelDate,
      b.route,
    ]),
    sale.lines.map((l) => [
      l.ticketNumber,
      l.bookingIndex ?? 0,
      l.passenger,
      l.carrier,
      l.cost,
      l.ancillaries?.map((a) => [a.purchaseSourceId, a.cost]),
    ]),
  ]);
}

export function useTicketSources(
  sale: TicketSaleDraft | undefined,
  set: (value: TicketSaleDraft) => void,
  primaryCarrier: string,
  issuer: (ticket: string, carrier: string) => string,
  posted?: { options: { id: string; name: string }[]; locked: readonly number[] },
) {
  const [confirmed, confirm] = useState('');
  const [selected, select] = useState<Set<number>>(() => new Set());
  const [error, showError] = useState('');
  const [moves, move] = useState(new Map<number, string>());
  if (!sale || (!sale.extraBookings && !posted)) return;
  const groups = [sale, ...(sale.extraBookings ?? [])];
  const locked = new Set(posted?.locked);
  // Posted ticket positions, itinerary, passenger identity and issuer are immutable
  // during a transfer. Only send changed line indices and source IDs for review.
  const originals = sale.lines.map((line) => groups[line.bookingIndex ?? 0]);
  const effective = originals.map((g, i) => moves.get(i) ?? g?.sourceId);
  const changes = [...moves]
    .sort(([a], [b]) => a - b)
    .map(([line, sourceId]) => ({ kind: 'source' as const, line, sourceId }));
  const key = JSON.stringify([reviewKey(sale), changes]);
  const directory = new Map(posted?.options.map((option) => [option.id, option.name]));
  for (const g of groups)
    if (g.sourceId && !directory.has(g.sourceId)) directory.set(g.sourceId, g.purchaseSource);
  const ids = [...directory.keys()];
  const primary = sale.lines.flatMap((line, i) => (!line.bookingIndex ? [i] : []));
  const mixed = primary.some((i) => effective[i] !== effective[primary[0] ?? 0]);
  const reset = () => {
    select(new Set());
    confirm('');
    showError('');
  };
  const choices = posted
    ? ids.map((sourceId, id) => ({
        id,
        name: directory.get(sourceId) ?? '',
        pnr: '',
        enabled: true,
      }))
    : groups.map((g, i) => ({
        id: i,
        name: g.purchaseSource || 'Select source',
        pnr: g.pnr,
        enabled: Boolean(g.sourceId),
      }));
  function toggle(indices: number[], checked: boolean) {
    select((previous) => {
      const next = new Set(previous);
      for (const i of indices) {
        if (checked) next.add(i);
        else next.delete(i);
      }
      return next;
    });
    showError('');
  }
  return {
    choices,
    posted: Boolean(posted),
    changes,
    locked,
    current: (index: number) =>
      posted ? ids.indexOf(effective[index] ?? '') : (sale.lines[index]?.bookingIndex ?? 0),
    prior: (index: number) => (moves.has(index) ? originals[index]?.purchaseSource : undefined),
    pnr: (index: number) => (posted && groups.length > 1 ? originals[index]?.pnr : undefined),
    primary,
    mixed,
    primarySource: effective[primary[0] ?? 0],
    ids,
    summary: posted
      ? effective.map((id) => ({
          sourceId: id,
          purchaseSource: id ? (directory.get(id) ?? '') : '',
        }))
      : undefined,
    selected,
    toggle,
    reset,
    error,
    confirmed: confirmed === key,
    confirm: (checked: boolean) => {
      confirm(checked ? key : '');
    },
    assign: (indices: ReadonlySet<number>, target: number) => {
      if (posted) {
        const id = ids[target];
        if (!id || !indices.size) return;
        if ([...indices].some((i) => locked.has(i))) {
          showError(
            'A supplier payment is pending or you lack supplier correction access. Select an eligible ticket.',
          );
          return;
        }
        const next = new Map(moves);
        for (const i of indices) {
          if (originals[i]?.sourceId === id) next.delete(i);
          else next.set(i, id);
        }
        move(next);
        reset();
        set(sale);
        return;
      }
      const result = assignTickets(sale, indices, target, primaryCarrier, issuer);
      if (typeof result === 'string') {
        showError(result);
        return;
      }
      reset();
      set(result);
    },
  };
}

type Selection = NonNullable<ReturnType<typeof useTicketSources>>;

function SourceOptions({ choices }: Pick<Selection, 'choices'>) {
  return choices.map(({ id, name, pnr, enabled }) => (
    <option key={id} value={id} disabled={!enabled}>
      {id + 1} · {name}
      {pnr ? ' · ' + pnr : ''}
    </option>
  ));
}

export function TicketSourceCell({
  selection,
  index,
  row,
}: {
  selection: Selection;
  index: number;
  row: Line;
}) {
  const selected = selection.current(index);
  const active = selection.choices[selected];
  const prior = selection.prior(index);
  const pnr = selection.pnr(index);
  const note = selection.locked.has(index) ? 'Settlement locked' : prior ? 'Was ' + prior : '';
  return (
    <div role="cell" className="ticket-source-cell" data-changed={prior ? 'true' : undefined}>
      <label>
        Source *
        <select
          data-validation-field={'lines.' + String(index) + '.bookingIndex'}
          aria-label={'Source for ticket ' + String(index + 1)}
          title={
            active &&
            [active.name, pnr ?? active.pnr, row.carrier, note].filter(Boolean).join(' · ')
          }
          value={selected}
          disabled={selection.locked.has(index)}
          onChange={(e) => {
            selection.assign(new Set([index]), e.target.selectedIndex);
          }}
        >
          <SourceOptions choices={selection.choices} />
        </select>
      </label>
      {(note || pnr) && (
        <small className="source-ticket-hint" title={note}>
          {[pnr, note].filter(Boolean).join(' · ')}
        </small>
      )}
    </div>
  );
}

export function SourceToolbar({
  selection,
  start,
  count,
  total,
}: {
  selection: Selection;
  start: number;
  count: number;
  total: number;
}) {
  const page = Array.from({ length: count }, (_, i) => start + i).filter(
    (i) => !selection.locked.has(i),
  );
  const all = page.length > 0 && page.every((i) => selection.selected.has(i));
  return (
    <div className="source-assign">
      <label>
        <input
          type="checkbox"
          checked={all}
          disabled={!page.length}
          onChange={(e) => {
            selection.toggle(page, e.target.checked);
          }}
        />
        {total === count ? 'Select all' : 'Select page'}
      </label>
      {count < total && selection.selected.size !== total - selection.locked.size && (
        <button
          type="button"
          onClick={() => {
            selection.toggle(
              Array.from({ length: total }, (_, i) => i).filter((i) => !selection.locked.has(i)),
              true,
            );
          }}
        >
          Select all {total - selection.locked.size}
        </button>
      )}
      <select
        aria-label="Assign selected tickets to source"
        value=""
        disabled={!selection.selected.size}
        onChange={(e) => {
          selection.assign(selection.selected, e.target.selectedIndex - 1);
        }}
      >
        <option value="" disabled>
          {selection.selected.size
            ? 'Assign ' + String(selection.selected.size) + ' selected to…'
            : 'Assign to source…'}
        </option>
        <SourceOptions choices={selection.choices} />
      </select>
      {selection.selected.size > 0 && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            selection.toggle([...selection.selected], false);
          }}
        >
          Clear selection
        </Button>
      )}
      {selection.posted && !selection.changes.length && (
        <span className="muted">Choose a new source on a ticket to correct its supplier.</span>
      )}
      {selection.error && <span role="alert">{selection.error}</span>}
    </div>
  );
}

export function SupplierSummary({
  sale,
  links,
  pricedLines,
  assignments,
  review,
  canSeeCost,
}: {
  review?: Selection;
  canSeeCost: boolean;
  assignments?: { sourceId?: string; purchaseSource: string }[];
  sale: TicketSaleDraft;
  links?: TicketLookups['supplierSources'];
  pricedLines: Pick<Line, 'cost'>[];
}) {
  const sources = new Map(links?.filter((s) => s.active && s.approved).map((s) => [s.id, s]));
  const rows = new Map<string, { name: string; amounts: string[] }>();
  const groups: Pick<TicketSaleDraft | Booking, 'sourceId' | 'purchaseSource'>[] = assignments ?? [
    sale,
    ...(sale.extraBookings ?? []),
  ];
  const buckets = groups.map((part, i) => {
    const link = part.sourceId ? sources.get(part.sourceId) : undefined;
    const sourceKey = (part.sourceId ?? '').trim() || 'missing-' + String(i);
    const key = review ? sourceKey : (link?.supplierId ?? sourceKey);
    const bucket = rows.get(key) ?? {
      name:
        (review ? part.purchaseSource : (link?.supplierName ?? part.purchaseSource)) ||
        'Source ' + String(i + 1),
      amounts: [],
    };
    rows.set(key, bucket);
    return bucket;
  });
  sale.lines.forEach((line, index) => {
    buckets[assignments ? index : (line.bookingIndex ?? 0)]?.amounts.push(
      pricedLines[index]?.cost ?? '',
    );
  });
  return (
    <Panel
      title={
        review
          ? 'Confirm ticket sources'
          : groups.every((b) => b.sourceId && sources.has(b.sourceId))
            ? 'Supplier costs'
            : 'Costs by source'
      }
    >
      <table
        className="ticket-source-summary"
        aria-label={canSeeCost ? 'Ticket purchase costs' : 'Ticket sources'}
      >
        <thead>
          <tr>
            <th>{review ? 'Source' : 'Supplier / source'}</th>
            <th>Tickets</th>
            {canSeeCost && <th>Cost · {sale.currency}</th>}
          </tr>
        </thead>
        <tbody>
          {[...rows].map(([id, row]) => (
            <tr key={id}>
              <th scope="row">{row.name}</th>
              <td>{row.amounts.length}</td>
              {canSeeCost && <td>{exact(totalMoney(row.amounts))}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{sale.lines.length}</td>
            {canSeeCost && <td>{exact(totalMoney(pricedLines.map((l) => l.cost)))}</td>}
          </tr>
        </tfoot>
      </table>
      {review && (
        <label className="source-review">
          <input
            type="checkbox"
            checked={review.confirmed}
            aria-label="Confirm ticket sources"
            data-validation-field="sourceConfirmation"
            onChange={(e) => {
              review.confirm(e.target.checked);
            }}
          />
          <span>
            I confirm the source for all {sale.lines.length}{' '}
            {sale.lines.length === 1 ? 'ticket' : 'tickets'}
          </span>
        </label>
      )}
    </Panel>
  );
}
