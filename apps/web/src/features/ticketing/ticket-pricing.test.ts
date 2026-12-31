import { describe, it, expect } from 'vitest';
import {
  manualPricing,
  routeFeeSchema,
  routineMasterSchema,
  ticketMasterCreateSchema,
  type TicketSaleDraft,
} from '@erp/contracts';
import {
  changePricingRoute,
  quoteTicket,
  analyseTicket,
  defaultsFor,
  resetChangedPrices,
} from './ticket-pricing';

const rule = { ...manualPricing, version: 2, mode: 'calculator' as const };
const v = {
  fare: '1000',
  tax: '200',
  commissionRate: '7',
  sell: '1100',
  aitRate: '10',
  aitBase: '250',
};
const row = {
  carrier: 'MH',
  issuer: '232',
  ticketNumber: '2320000000001',
  passenger: 'Sample',
  category: 'adult' as const,
  supplierTax: '0',
  cost: '',
  sell: '',
};
describe('Receipt pricing', () => {
  it('keeps route fees inside selling, with no commission or tax on the fee', () => {
    for (const currencyRule of [rule, { ...rule, aitBasis: 'commission' as const }]) {
      const fixed = quoteTicket(v, currencyRule, { mode: 'fixed', amount: '50' }).quote;
      const pct = quoteTicket(v, currencyRule, { mode: 'percentage', rate: '7' }).quote;
      expect(fixed?.sell).toBe('994.00');
      expect(pct?.sell).toBe('1000.00');
      expect(pct?.pricing).toEqual(fixed?.pricing);
      expect(pct?.pricing.commission).toBe('56.0000');
      expect(quoteTicket(v, currencyRule, { mode: 'auto' })).toEqual(quoteTicket(v, currencyRule));
      expect(
        quoteTicket({ ...v, sellOverride: true }, currencyRule, { mode: 'fixed', amount: '50' })
          .quote?.sell,
      ).toBe(v.sell);
      expect(
        quoteTicket({ ...v, tax: '1000' }, currencyRule, { mode: 'percentage', rate: '7' }).quote
          ?.sell,
      ).toBe('1000.00');
    }
  });
  it('uses the booking source commission and preserves applied prices when route rules change', () => {
    const route = {
      referenceFare: '1000',
      taxAmount: '200',
      sourceCommissions: { xyz: '5' },
      commissionRate: '7',
      routeFee: { mode: 'percentage' as const, rate: '4.25' },
    };
    const defaults = defaultsFor(row, route, 'xyz', rule);
    expect(defaults.fare).toBe('');
    expect(defaults.sell).toBe('');
    const first = quoteTicket({ ...defaults, fare: '1000' }, rule, route.routeFee).quote;
    expect(first?.cost).toBe('960.0000');
    expect(first?.sell).toBe('994.00');
    const changed = { ...route, routeFee: { mode: 'fixed' as const, amount: '75' } };
    const existing = defaultsFor({ ...row, ...first }, changed, 'xyz', rule);
    expect(quoteTicket(existing, rule, changed.routeFee).quote?.sell).toBe('994.00');
  });
  it('distinguishes commission from an old fee and preserves entered fare and tax on route selection', () => {
    const blank = defaultsFor(row, undefined, '', rule);
    expect(blank.commissionRate).toBe('');
    const route = {
      commissionRate: '7',
      taxAmount: '100',
      sourceCommissions: { abc: '0' },
      routeFee: { mode: 'percentage' as const, rate: '6' },
    };
    const start = { ...blank, fare: '500', tax: '200', taxEdited: true, sell: '550' };
    const selected = changePricingRoute(start, route, 'xyz');
    expect(selected).toMatchObject({ fare: '500', tax: '200', commissionRate: '7', sell: '550' });
    expect(changePricingRoute(selected, route, 'abc').commissionRate).toBe('0');
    expect(changePricingRoute(blank, route, '').tax).toBe('100');
    expect(changePricingRoute(blank, { routeFee: route.routeFee }, '').commissionRate).toBe('0');
    for (const country of [rule, { ...rule, aitBasis: 'commission' as const, aitRate: '10' }]) {
      const priced = { ...selected, aitRate: country.aitRate };
      const q = quoteTicket(priced, country).quote;
      expect(q).toMatchObject({
        cost: '479.0000',
        sell: '550',
        pricing: { commission: '21.0000', ait: country.aitBasis === 'off' ? '0.0000' : '2.1000' },
      });
      expect(quoteTicket({ ...priced, customFee: '20' }, country).quote?.sell).toBe('499.00');
      expect(quoteTicket({ ...priced, customFee: '0' }, country).quote?.sell).toBe('479.00');
      expect(quoteTicket({ ...priced, customFee: '-7' }, country).error).toBeTruthy();
      expect(
        defaultsFor({ ...row, ...q }, { ...route, commissionRate: '5' }, 'xyz', country),
      ).toMatchObject({ commissionRate: '7', sell: '550', tax: '200', fare: '500' });
    }
  });
  it('requires explicitly typed, bounded route-only fees and protects the routine editor', () => {
    const op = {
      operationId: '01112222-2222-4222-8222-222222222222',
      name: 'Example',
      kind: 'route',
      sector: 'DAC/KUL',
      details: { routeFee: { mode: 'fixed', amount: '0' } },
    };
    expect(ticketMasterCreateSchema.safeParse(op).success).toBe(true);
    expect(routineMasterSchema.safeParse(op).success).toBe(false);
    expect(
      ticketMasterCreateSchema.safeParse({ ...op, kind: 'source', sector: undefined }).success,
    ).toBe(false);
    for (const fee of [
      { mode: 'percentage', rate: '101' },
      { mode: 'fixed', amount: '-5' },
      { mode: 'auto', rate: '2' },
      { mode: 'percentage', rate: 7 },
    ]) {
      expect(routeFeeSchema.safeParse(fee).success).toBe(false);
    }
  });
  it('applies commission after removing included tax, preserves the final sell and does not post AIT', () => {
    const { quote: q, error } = quoteTicket(v, rule);
    expect(error).toBeUndefined();
    expect(q?.pricing.commission).toBe('56.0000');
    expect(q?.cost).toBe('944.0000');
    expect(q?.sell).toBe('1100');
    expect(q?.pricing.ait).toBe('0.0000');
    const bd = quoteTicket(v, { ...rule, aitBasis: 'commission' }).quote;
    expect(bd?.pricing.ait).toBe('5.6000');
    expect(bd?.cost).toBe(q?.cost);
    expect(quoteTicket(v, { ...rule, aitBasis: 'eligible' }).quote?.pricing.ait).toBe('25.0000');
  });
  it('honours route, source and recorded prices in order', () => {
    const route = {
      referenceFare: '850',
      taxAmount: '60',
      commissionRate: '3',
      sourceCommissions: { abc: '5' },
    };
    expect(defaultsFor(row, route, 'xyz', rule).commissionRate).toBe('3');
    expect(defaultsFor(row, route, 'abc', rule).commissionRate).toBe('5');
    const q = quoteTicket(v, rule).quote;
    expect(defaultsFor({ ...row, ...q }, route, 'abc', rule).commissionRate).toBe('7');
  });
  it('requires a fresh quote only for the booking which changed supplier', () => {
    const priced = { ...row, ...quoteTicket(v, rule).quote };
    const sale = {
      kind: 'sale',
      currency: 'MYR',
      settlement: 'supplier_credit',
      customerId: '',
      supplierId: '',
      accountingDate: '2026-12-26',
      businessDate: '2026-12-26',
      travelDate: '2026-12-27',
      sector: 'KUL/DAC',
      purchaseSource: 'A',
      settlementReference: '',
      pnr: 'ABC123',
      sourceId: 'a',
      extraBookings: [
        {
          sourceId: 'b',
          purchaseSource: 'B',
          sector: 'DAC/KUL',
          pnr: 'DEF456',
          travelDate: '2026-12-28',
        },
      ],
      lines: [priced, { ...priced, bookingIndex: 1 }],
    } satisfies TicketSaleDraft;
    const result = resetChangedPrices(sale, { ...sale, sourceId: 'c' });
    expect(result.lines[0]?.pricing).toBeUndefined();
    expect(result.lines[1]?.pricing?.commission).toBe('56.0000');
    expect(sale.lines[0]?.pricing?.commission).toBe('56.0000');
  });
  it('blocks invalid fares, rates, negative values and tax above fare', () => {
    for (const invalid of [
      { fare: '' },
      { tax: '1001' },
      { commissionRate: '101' },
      { commissionRate: '-1' },
      { sell: '0' },
    ])
      expect(quoteTicket({ ...v, ...invalid }, rule).error).toBeTruthy();
    expect(
      quoteTicket({ ...v, fare: '1', tax: '0', commissionRate: '0.005' }, rule).quote?.cost,
    ).toBe('0.9999');
  });
  it('separates markup, service margin and commission and keeps missing manual values unknown', () => {
    const sample = {
      id: 'a',
      day: '2026-12-26',
      ticket: 't',
      receipt: 'r',
      branch: 'b',
      staff: 's',
      carrier: 'c',
      source: 'x',
      journal: null,
      cost: '954',
      sell: '1120',
      ticketTax: '200',
      services: '20',
      serviceCost: '10',
      refund: '0',
      pricing: null,
    };
    expect(analyseTicket(sample).commission).toBeNull();
    const a = analyseTicket({ ...sample, pricing: quoteTicket(v, rule).quote?.pricing ?? null });
    expect(
      a.commission
        ?.plus(a.markup ?? '0')
        .plus(a.servicesMargin)
        .equals(a.margin),
    ).toBe(true);
    expect(a.beforeTax?.toFixed(2)).toBe('920.00');
  });
});
