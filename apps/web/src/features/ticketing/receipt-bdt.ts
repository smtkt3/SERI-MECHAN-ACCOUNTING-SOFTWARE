import { ticketSaleDraftSchema } from '@erp/contracts';
import { parseFinancialDecimal, roundDecimal } from '@erp/financial-math';

const sellPrice = ticketSaleDraftSchema.shape.lines.element.shape.sell;
const bdtDisplay = {
  name: 'BDT display quote',
  precision: 36,
  scale: 2,
  maxIntegerDigits: 34,
  allowNegative: false,
  allowZero: true,
};

// Round display quotes individually so the total matches the amounts visible on each ticket.
export function receiptBdtPrice(sellingAmount: string, baseToBdtRate: string): string | undefined {
  const sell = sellPrice.safeParse(sellingAmount);
  if (!sell.success) return undefined;
  return roundDecimal(
    parseFinancialDecimal(sell.data).times(parseFinancialDecimal(baseToBdtRate, 'EXCHANGE_RATE')),
    2,
  );
}

export function sumReceiptBdtPrices(prices: (string | undefined)[]): string | undefined {
  const shown = prices.filter((price) => price !== undefined);
  if (shown.length === 0) return undefined;
  const total = shown.reduce(
    (sum, price) => sum.plus(parseFinancialDecimal(price, bdtDisplay)),
    parseFinancialDecimal('0', bdtDisplay),
  );
  return roundDecimal(total, 2);
}
