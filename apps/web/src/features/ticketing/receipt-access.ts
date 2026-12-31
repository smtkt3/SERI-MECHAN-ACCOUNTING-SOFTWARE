import { parseFinancialDecimal } from '@erp/financial-math';
import type { ReceiptAccess } from '@erp/contracts';

function shift(day: string, n: number) {
  const time = new Date(day + 'T00:00:00Z');
  time.setUTCDate(time.getUTCDate() + n);
  return time.toISOString().slice(0, 10);
}

export function receiptDateWindow(policy: ReceiptAccess | undefined, today: string) {
  if (policy?.owner || policy?.mode === 'full')
    return { readOnly: false, min: undefined, max: undefined };
  if (policy?.mode === 'range' && policy.from && policy.to)
    return { readOnly: false, min: policy.from, max: policy.to };
  if (policy?.mode === 'limited' && (policy.pastDays || policy.futureDays))
    return {
      readOnly: false,
      min: shift(today, -policy.pastDays),
      max: shift(today, policy.futureDays),
    };
  return { readOnly: true, min: today, max: today };
}

export function entryDateError(
  policy: ReceiptAccess | undefined,
  today: string,
  date: string,
  posting: boolean,
) {
  const { min, max, readOnly } = receiptDateWindow(policy, today);
  if (!date) return 'Choose an entry date.';
  if ((min && date < min) || (max && date > max))
    return readOnly
      ? 'Only today is allowed for your account.'
      : 'Choose a date in your permitted range.';
  return posting && date > today
    ? 'Future receipts cannot be posted yet. Use today or an earlier permitted date.'
    : undefined;
}

interface TicketPrice {
  cost: string;
  sell: string;
  sourceId?: string;
}
export function receiptPriceError(
  policy: ReceiptAccess | undefined,
  today: string,
  date: string,
  ticket: TicketPrice,
  prior?: TicketPrice,
) {
  const value = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,4})?$/;
  if (!value.test(ticket.sell) || !value.test(ticket.cost)) return;
  const cost = parseFinancialDecimal(ticket.cost);
  const sell = parseFinancialDecimal(ticket.sell);
  if (sell.gte(cost)) return;
  if (
    prior &&
    prior.sourceId === ticket.sourceId &&
    value.test(prior.cost) &&
    value.test(prior.sell) &&
    cost.eq(prior.cost) &&
    sell.eq(prior.sell)
  )
    return;
  const grant = policy?.losses.find(
    (g) =>
      g.sourceId === ticket.sourceId &&
      g.from <= today &&
      g.to >= today &&
      g.from <= date &&
      g.to >= date,
  );
  if (!grant)
    return 'Sell price is below cost. Increase it or ask the owner for a source exception.';
  const loss = cost.minus(sell);
  if (grant.maxAmount !== null && loss.gt(grant.maxAmount))
    return 'Maximum loss per ticket is ' + grant.maxAmount + '.';
  if (grant.maxPercent !== null && loss.times('100').gt(cost.times(grant.maxPercent)))
    return 'Maximum loss is ' + grant.maxPercent + '% of cost.';
  return undefined;
}
