import { accountingDay, localDay } from '../../src/shared/format';

export const plannedHosts = { MY: 'my.smaccounting.com', BD: 'bd.smaccounting.com' } as const;
export const dhakaToday = (now?: Date) => localDay('Asia/Dhaka', now);
export { accountingDay };
export function taka(raw: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return '—';
  const [whole = '', fraction = ''] = raw.replace(/^-/, '').split('.');
  const lead = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  const amount = (lead ? lead + ',' : '') + whole.slice(-3);
  return (
    (raw.startsWith('-') ? '−' : '') +
    '৳' +
    amount +
    '.' +
    fraction.replace(/0+$/, '').padEnd(2, '0')
  );
}
export const directories = {
  agent: 'Agents',
  direct: 'Customers',
  carrier: 'Airlines',
  sector: 'Sectors',
  route: 'Routes',
  hotel: 'Hotels',
} as const;
export type Kind = keyof typeof directories;
export const singular = {
  agent: 'agent',
  direct: 'customer',
  carrier: 'airline',
  sector: 'sector',
  route: 'route',
  hotel: 'hotel',
};
export function isDirectory(value: string): value is Kind {
  return Object.hasOwn(directories, value);
}
