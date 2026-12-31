import { describe, expect, it } from 'vitest';
import { ticketSaleDraftSchema, type TicketReceiptOptions } from '@erp/contracts';
import { itineraryOptions, sourceChoices } from './receipt-itinerary';
import {
  addSource,
  assignTickets,
  changeBookingJourney,
  copyFirstJourney,
  extraCarrier,
} from './ticket-sources';

const id = (n: number) => '019b4a00-0faa-7000-8000-00000000000' + String(n);
const catalog: TicketReceiptOptions = {
  sources: [],
  routes: [
    {
      id: id(1),
      kind: 'route',
      code: 'R1',
      name: 'KUL/DAC',
      sector: null,
      details: { sectorId: id(2), carrierId: id(3) },
    },
  ],
  sectors: [{ id: id(2), kind: 'sector', code: 'S1', name: 'KUL/DAC', sector: null }],
  carriers: [
    { id: id(3), kind: 'carrier', code: '232', name: 'MH', sector: null },
    { id: id(4), kind: 'carrier', code: 'BS', name: '779', sector: null },
  ],
};
const firstDay = '2026-12-27';
const sale = ticketSaleDraftSchema.parse({
  kind: 'sale',
  accountingDate: firstDay,
  businessDate: firstDay,
  travelDate: firstDay,
  currency: 'MYR',
  customerId: id(5),
  pnr: 'ONE111',
  sector: 'KUL/DAC',
  routeId: id(1),
  route: 'KUL/DAC-MH',
  sourceId: id(6),
  purchaseSource: 'First',
  settlement: 'supplier_credit',
  supplierId: id(7),
  settlementReference: 'Supplier',
  extraBookings: [
    {
      sourceId: id(8),
      purchaseSource: 'Second',
      sector: 'DAC/CGP',
      route: 'DAC/CGP-BS',
      pnr: 'TWO222',
      travelDate: '2026-12-29',
    },
    {
      sourceId: id(9),
      purchaseSource: 'Third',
      sector: 'CGP/DAC',
      route: 'CGP/DAC-BS',
      pnr: 'END333',
      travelDate: '2027-01-05',
    },
  ],
  lines: ['MH', 'BS', 'BS'].map((carrier, index) => ({
    bookingIndex: index,
    carrier,
    ticketNumber: '1000000' + String(index),
    issuer: index ? '779' : '232',
    category: 'adult',
    passenger: 'Example',
    sell: '50',
    cost: '40',
    supplierTax: '0',
  })),
});
const issuer = (_ticket: string, carrier: string) => (carrier === 'MH' ? '232' : '779');

describe('Multi-source receipt itinerary', () => {
  it('shows only source names and keeps codes searchable without changing route labels', () => {
    expect(sourceChoices([{ id: id(5), name: 'IATA KUL', code: 'SRC-KUL' }])).toEqual([
      { id: id(5), label: 'IATA KUL', searchText: 'SRC-KUL' },
    ]);
    expect(itineraryOptions(catalog).routeChoices[0]?.detail).toBe('R1');
    const shortened = itineraryOptions({
      ...catalog,
      routes: catalog.routes.map((r) => ({ ...r, code: 'RTE-LEGACY', displayCode: 'RT-0001' })),
    });
    expect(shortened.routeChoices[0]).toEqual({
      id: id(1),
      label: 'KUL/DAC-MH',
      searchText: 'RT-0001',
      detail: undefined,
    });
  });

  it('resolves the mapped sector and normalizes both legacy and regular airline records', () => {
    const { routes, carrierChoices } = itineraryOptions(catalog);
    expect(routes[0]).toMatchObject({ sector: 'KUL/DAC', carrier: 'MH', name: 'KUL/DAC-MH' });
    expect(carrierChoices.map((c) => c.label)).toEqual(['MH · 232', 'BS · 779']);
    expect(catalog.carriers[0]?.code).toBe('232');
  });
  it('copies the first itinerary only and leaves the other tickets, PNR and supplier alone', () => {
    const next = copyFirstJourney(sale, 2, 'MH', issuer);
    expect(next.extraBookings?.[1]).toMatchObject({
      sourceId: id(9),
      purchaseSource: 'Third',
      pnr: 'END333',
      routeId: id(1),
      route: 'KUL/DAC-MH',
      sector: 'KUL/DAC',
      travelDate: firstDay,
    });
    expect(next.extraBookings?.[0]).toBe(sale.extraBookings?.[0]);
    expect(next.lines[0]).toBe(sale.lines[0]);
    expect(next.lines[1]).toBe(sale.lines[1]);
    expect(next.lines[2]).toEqual({ ...sale.lines[2], carrier: 'MH', issuer: '232' });
    expect(sale.lines[2]?.carrier).toBe('BS');
  });
  it('preserves a manually selected carrier while entering a sector and when moving tickets', () => {
    const partial = changeBookingJourney(sale, 1, { sector: 'DAC/' }, 'MH', issuer);
    const group = partial.extraBookings?.[0];
    expect(group && extraCarrier(group)).toBe('MH');
    const completed = changeBookingJourney(partial, 1, { sector: 'DAC/KUL' }, 'MH', issuer);
    expect(completed.extraBookings?.[0]?.route).toBe('DAC/KUL-MH');
    expect(assignTickets(completed, new Set([2]), 1, 'MH', issuer)).toMatchObject({
      lines: [
        { carrier: 'MH' },
        { carrier: 'MH' },
        { bookingIndex: 1, carrier: 'MH', issuer: '232' },
      ],
    });
  });
  it('keeps a newly added booking independent until the user copies the journey', () => {
    const next = addSource(sale);
    expect(next.extraBookings?.at(-1)).toEqual({
      sourceId: '',
      purchaseSource: '',
      sector: '',
      pnr: '',
      travelDate: firstDay,
    });
    expect(next.lines).toBe(sale.lines);
  });
});
