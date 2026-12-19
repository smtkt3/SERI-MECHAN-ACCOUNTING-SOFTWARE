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

export function exact(value: string) {
  const [integer, fractional] = value.split('.');
  return (
    (integer ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') +
    (fractional === undefined ? '' : '.' + fractional)
  );
}

// Compact only redundant storage-scale zeros. Keep every significant decimal digit.
export function summaryMoney(value: string, currency: string) {
  if (currency !== edition.baseCurrency) return exact(value);
  const [integer = '', fraction = ''] = value.split('.');
  if (/[^0]/.test(fraction.slice(2))) return exact(value);
  return exact(integer + '.' + fraction.padEnd(2, '0').slice(0, 2));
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
