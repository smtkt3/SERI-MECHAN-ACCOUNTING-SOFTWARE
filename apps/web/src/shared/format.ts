import { z } from 'zod';

export function exact(value: string) {
  const [integer, fractional] = value.split('.');
  return (
    (integer ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') +
    (fractional === undefined ? '' : '.' + fractional)
  );
}

export function accountingDay(date: string) {
  const result = z.iso.date().safeParse(date);
  if (!result.success) return date;
  return [date.slice(8), date.slice(5, 7), date.slice(0, 4)].join('/');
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
  return Intl.DateTimeFormat('en-MY', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value),
  );
}
