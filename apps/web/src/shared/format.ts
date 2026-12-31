import { formatFixedDecimal, parseFinancialDecimal } from '@erp/financial-math';
import { edition } from './edition';
import { z } from 'zod';

// Accept correctly grouped pasted values without rounding or reinterpreting decimal commas.
export function ungroupDecimal(value: string) {
  return /^-?[1-9][0-9]{0,2}(?:,[0-9]{3})+(?:\.[0-9]+)?$/.test(value)
    ? value.replaceAll(',', '')
    : value;
}

// Balance fields can be withheld by section permissions.
export function visibleAmount(value: string | null | undefined) {
  return typeof value === 'string' ? exact(value) : '—';
}

export function groupedDigits(value: string) {
  const [integer, fractional] = value.split('.');
  return (
    (integer ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') +
    (fractional === undefined ? '' : '.' + fractional)
  );
}

// Two places are a display boundary only. Rates and persisted decimals stay exact.
export function displayAmount(value: string) {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return value;
  if (/^-?0(?:\.0+)?$/.test(value)) return '0.00';
  // Aggregated totals may be wider than an individual MONEY column.
  if (value.length > 75 || (value.split('.')[1]?.length ?? 0) > 10) return value;
  const rounded = formatFixedDecimal(
    parseFinancialDecimal(value, {
      name: 'Display',
      precision: 80,
      scale: 10,
      maxIntegerDigits: 70,
      allowNegative: true,
      allowZero: true,
    }),
    2,
  );
  return rounded === '-0.00' ? '0.00' : rounded;
}

export function exact(value: string) {
  return groupedDigits(displayAmount(value));
}

export function summaryMoney(value: string, currency: string) {
  return currency === 'MYR' || currency === 'BDT' ? exact(value) : groupedDigits(value);
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const isoDate = z.iso.date();

export function accountingDay(date: string) {
  const result = isoDate.safeParse(date);
  if (!result.success) return date;
  return [date.slice(8), months[Number(date.slice(5, 7)) - 1], date.slice(0, 4)].join(' ');
}

export function localDay(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (key: string) => parts.find((entry) => entry.type === key)?.value;
  return [part('year'), part('month'), part('day')].join('-');
}

export function eventTime(value: string, timeZone: string) {
  return Intl.DateTimeFormat(edition.locale, {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}
