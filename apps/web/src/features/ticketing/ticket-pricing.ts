import {
  receiptRateSchema,
  ticketCalculationSchema,
  type TicketCalculation,
  type ReceiptPricing,
  type TicketSaleDraft,
  type MasterDetails,
  type RouteFee,
  type CommissionReport,
} from '@erp/contracts';
import {
  parseFinancialDecimal as dec,
  formatFixedDecimal as fixed,
  roundDecimal,
} from '@erp/financial-math';
import { difference, isPrice, withFee } from '@/shared/agency-fee';

export interface QuoteInput {
  fare: string;
  commissionRate: string;
  tax: string;
  sell: string;
  aitRate: string;
  aitBase: string;
  sellOverride?: boolean;
  customFee?: string;
  taxEdited?: boolean;
}
export interface Quote {
  cost: string;
  sell: string;
  supplierTax: string;
  pricing: TicketCalculation;
}
const percentage = (value: string, rate: string) =>
  roundDecimal(dec(value).times(rate).dividedBy('100'), 4, 'half_up');

// A route fee is a suggestion for the included margin. A sale still stores
// one final selling price, never a second charge or a second journal line.
export function routeFeeAmount(fee: RouteFee | undefined, baseFare: string) {
  if (!fee || fee.mode === 'auto') return undefined;
  if (fee.mode === 'fixed') return isPrice(fee.amount) ? fee.amount : '';
  return isPrice(baseFare) && receiptRateSchema.safeParse(fee.rate).success
    ? percentage(baseFare, fee.rate)
    : '';
}

export function routeCommission(route: MasterDetails | undefined, source: string) {
  return route?.sourceCommissions?.[source] ?? route?.commissionRate ?? '0';
}

export function pricingForTicket(
  draft: TicketSaleDraft,
  index: number,
  routes: readonly { id: string; details?: MasterDetails }[],
) {
  const bookingIndex = draft.lines[index]?.bookingIndex;
  const booking = bookingIndex ? draft.extraBookings?.[bookingIndex - 1] : draft;
  const route = routes.find((r) => r.id === booking?.routeId)?.details;
  return { booking, route, source: booking?.sourceId ?? '' };
}

// Preserve typed amounts, but never carry one supplier's commission into another booking.
export function changePricingRoute(
  inputs: QuoteInput,
  route: MasterDetails | undefined,
  source: string,
): QuoteInput {
  return {
    ...inputs,
    commissionRate: route ? routeCommission(route, source) : '',
    tax: inputs.taxEdited ? inputs.tax : (route?.taxAmount ?? '0'),
  };
}

export function suggestedSell(v: QuoteInput, cost: string, fee?: RouteFee) {
  if (v.customFee !== undefined) return withFee(cost, v.customFee);
  const amount = routeFeeAmount(fee, difference(v.fare, v.tax));
  return amount === undefined || v.sellOverride ? v.sell : withFee(cost, amount);
}

export function quoteTicket(
  v: QuoteInput,
  rule: ReceiptPricing,
  fee?: RouteFee,
): { quote?: Quote; error?: string } {
  if (!isPrice(v.fare) || dec(v.fare).lte('0'))
    return { error: 'Enter the airline fare including ticket tax.' };
  if (!isPrice(v.tax) || dec(v.tax).gt(v.fare))
    return { error: 'Ticket tax must be between zero and the inclusive fare.' };
  if (!receiptRateSchema.safeParse(v.commissionRate).success)
    return { error: 'Enter a commission rate between 0 and 100%.' };
  const commission = percentage(fixed(dec(v.fare).minus(v.tax), 4), v.commissionRate);
  const cost = fixed(dec(v.fare).minus(commission), 4);
  if (dec(cost).lte('0')) return { error: 'Supplier cost must be positive.' };
  const aitBasis = rule.aitBasis;
  const aitBase =
    aitBasis === 'eligible' ? v.aitBase : aitBasis === 'commission' ? commission : '0';
  const aitRate = aitBasis === 'off' ? '0' : v.aitRate;
  if (!isPrice(aitBase) || dec(aitBase).gt(v.fare) || !receiptRateSchema.safeParse(aitRate).success)
    return { error: 'Check the AIT basis and percentage.' };
  const pricing = ticketCalculationSchema.safeParse({
    version: rule.version,
    mode: 'calculator',
    fare: v.fare,
    tax: v.tax,
    commissionRate: v.commissionRate,
    commission,
    aitBasis,
    aitRate,
    aitBase,
    ait: percentage(aitBase, aitRate),
  });
  if (!pricing.success) return { error: 'Check the pricing defaults and entered amounts.' };
  const sell = suggestedSell(v, cost, fee);
  return {
    quote: { cost, sell, supplierTax: v.tax, pricing: pricing.data },
    ...(!isPrice(sell) || dec(sell).lte('0') ? { error: 'Enter a positive selling price.' } : {}),
  };
}
export function defaultsFor(
  row: TicketSaleDraft['lines'][number],
  route: MasterDetails | undefined,
  source: string,
  rule: ReceiptPricing,
): QuoteInput {
  const p = row.pricing;
  const inputs: QuoteInput = {
    fare: p?.fare ?? '',
    commissionRate: p?.commissionRate ?? (route ? routeCommission(route, source) : ''),
    tax: p?.tax ?? route?.taxAmount ?? '0',
    sell: row.sell,
    aitRate: p?.aitRate ?? rule.aitRate,
    aitBase: p?.aitBase ?? '',
  };
  if (p) inputs.sellOverride = true;
  return inputs;
}
// Changing a booking invalidates only its unposted quote. Never recalculate a posted sale.
export function pricingContext(draft: TicketSaleDraft, index: number) {
  const line = draft.lines[index];
  const b = line?.bookingIndex ? draft.extraBookings?.[line.bookingIndex - 1] : draft;
  return JSON.stringify([b?.sourceId, b?.routeId, b?.sector]);
}
export function resetChangedPrices(previous: TicketSaleDraft, next: TicketSaleDraft) {
  const lines = next.lines.map((line, i) => {
    if (!line.pricing || pricingContext(previous, i) === pricingContext(next, i)) return line;
    return { ...line, pricing: undefined, cost: '', sell: '', supplierTax: '0' };
  });
  return lines.some((line, i) => line !== next.lines[i]) ? { ...next, lines } : next;
}
export function analyseTicket(r: CommissionReport['rows'][number]) {
  const sale = dec(r.sell),
    cost = dec(r.cost),
    tax = dec(r.ticketTax),
    service = dec(r.services);
  const p = r.pricing;
  return {
    ...r,
    sale,
    costAmount: cost,
    margin: sale.minus(cost),
    taxAmount: tax,
    beforeTax: p ? sale.minus(tax) : null,
    commission: p ? dec(p.commission) : null,
    markup: p ? sale.minus(service).minus(p.fare) : null,
    servicesMargin: service.minus(r.serviceCost),
    ait: p && p.aitBasis !== 'off' ? dec(p.ait) : null,
  };
}
