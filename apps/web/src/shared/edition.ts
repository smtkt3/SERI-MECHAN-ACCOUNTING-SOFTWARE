import type { CompanyEdition, CompanyLocale } from '@erp/contracts';

// Build-time presentation defaults only. The server independently verifies
// membership, the company's edition, its subscriptions and operation grants.
export const editions = {
  MY: {
    edition: 'MY',
    baseCurrency: 'MYR',
    timezone: 'Asia/Kuala_Lumpur',
    locale: 'en-MY',
    zoneLabel: 'MYT',
    timeLabel: 'Malaysia time',
    offset: '+08:00',
    moneyPrefix: 'RM ',
    origin: 'KUL',
    phoneExample: '+60 12-345 6789',
    taxReview: 'MyInvois',
  },
  BD: {
    edition: 'BD',
    baseCurrency: 'BDT',
    timezone: 'Asia/Dhaka',
    locale: 'en-BD',
    zoneLabel: 'Dhaka time',
    timeLabel: 'Dhaka time',
    offset: '+06:00',
    moneyPrefix: '৳ ',
    origin: 'DAC',
    phoneExample: '+880 1XXX-XXXXXX',
    taxReview: 'VAT',
  },
} as const satisfies Record<CompanyEdition, CompanyLocale & Record<string, string>>;

export const isBangladesh = process.env.NEXT_PUBLIC_WORKSPACE_EDITION === 'BD';
export const isPrivateBangladesh = isBangladesh && process.env.NEXT_PUBLIC_PRIVATE_BD === '1';
// UI visibility only. Native staging has no local walkthrough or records relay.
export function companyRecords(generation: string) {
  return isPrivateBangladesh || generation.startsWith('records.');
}
export const edition = editions[isBangladesh ? 'BD' : 'MY'];

export function localMinute(instant: string, region = edition) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: region.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(instant));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const { year, month, day, hour, minute } = values;
  if (!year || !month || !day || !hour || !minute) throw new Error('Incomplete local date');
  return year + '-' + month + '-' + day + 'T' + hour + ':' + minute;
}

export function settingsPolicyPath(path: string, region = edition) {
  return region.edition === 'BD' && (path === '/settings/bd-vat' || path === '/settings#bd-vat')
    ? '/settings#myinvois'
    : path;
}
