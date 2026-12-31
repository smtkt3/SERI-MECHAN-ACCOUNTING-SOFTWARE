import { formatFixedDecimal, parseFinancialDecimal } from '@erp/financial-math';

// Ancillaries persist a base and a separate fee. All other editors persist the
// final price. Keep the conversion here, outside posting and reporting.
export interface Price {
  cost: string;
  sell: string;
  agencyFee?: string;
}
export type PriceEdit = 'sell' | 'cost' | 'agencyFee' | 'auto';
export const isPrice = (v: string) => /^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/.test(v);
const exact = (v: ReturnType<typeof parseFinancialDecimal>) =>
  formatFixedDecimal(v, v.decimalPlaces() > 2 ? 4 : 2);
export function withFee(base: string, fee: string) {
  return isPrice(base) && isPrice(fee) ? exact(parseFinancialDecimal(base).plus(fee)) : '';
}
export function difference(sell: string, cost: string) {
  return isPrice(cost) && isPrice(sell) ? exact(parseFinancialDecimal(sell).minus(cost)) : '';
}
export function autoFee(cost: string, sell: string) {
  const margin = difference(sell, cost);
  return margin.startsWith('-') ? '0.00' : margin;
}
export function finalPrice(value: Price) {
  return value.agencyFee === undefined ? value.sell : withFee(value.sell, value.agencyFee || '0');
}
export function editPrice(value: Price, custom: string | undefined, key: PriceEdit, raw: string) {
  const cost = key === 'cost' ? raw : value.cost;
  const override = key === 'agencyFee' && raw !== '' ? raw : key === 'cost' ? custom : undefined;
  const gross =
    key === 'sell' ? raw : override !== undefined ? withFee(cost, override) : finalPrice(value);
  const fee = override ?? autoFee(cost, gross);
  const split = value.agencyFee !== undefined;
  const price: Price = split
    ? {
        cost,
        sell: isPrice(gross) && isPrice(fee) ? difference(gross, fee) : gross,
        agencyFee: fee || '0',
      }
    : { cost, sell: gross };
  return { price, custom: override, gross };
}
