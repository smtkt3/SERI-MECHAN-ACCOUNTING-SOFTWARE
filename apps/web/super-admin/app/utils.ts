import type { CompanyEdition, Subscriber, SubscriptionOverview } from '@erp/contracts';
export const accountingSignIn = 'https://localhost:54877/sign-in';
const countries = {
  MY: { name: 'Malaysia', currency: 'MYR', city: 'Kuala Lumpur', zone: 'Asia/Kuala_Lumpur' },
  BD: { name: 'Bangladesh', currency: 'BDT', city: 'Dhaka', zone: 'Asia/Dhaka' },
};
export const country = (edition: CompanyEdition = 'MY') => countries[edition];
type Calendar = Pick<SubscriptionOverview, 'today' | 'dhakaToday' | 'rehearsal' | 'delivery'>;
export function localEditions(data: Calendar) {
  return (
    data.rehearsal === true &&
    !!data.dhakaToday &&
    data.delivery?.mode === 'local' &&
    data.delivery.signIn === 'https://localhost:54897/sign-in'
  );
}
export function businessToday(data: Calendar, edition: CompanyEdition = 'MY') {
  if (edition === 'MY') return data.today;
  if (!localEditions(data) || !data.dhakaToday) throw Error('Dhaka calendar unavailable.');
  return data.dhakaToday;
}
export const money = (value: string) => {
  const [whole = '0', frac = ''] = value.split('.');
  return 'RM ' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + frac.padEnd(2, '0');
};
export const day = (value: string, edition?: CompanyEdition) =>
  new Date(value).toLocaleDateString('en-GB', {
    timeZone: country(edition).zone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
export const days = (d: string, today: string) =>
  Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
export function termEnd(start: string, cycle: string, trial: boolean) {
  if (!start) return '';
  const date = new Date(start + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime())) return '';
  if (trial) date.setUTCDate(date.getUTCDate() + 13);
  else {
    const original = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() + (cycle === 'Monthly' ? 1 : 12), 1);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(original - 1, last));
  }
  return date.toISOString().slice(0, 10);
}
export function nextTerm(b: Subscriber, today: string) {
  const first = new Date(Math.max(Date.parse(today), Date.parse(b.end) + 86400000))
    .toISOString()
    .slice(0, 10);
  return termEnd(first, b.cycle, false);
}
export function expiry(b: Subscriber, today: string) {
  return !b.suspended && days(b.end, today) >= 0 && days(b.end, today) <= 30;
}
export const labels: Record<string, string> = {
  create: 'Business created',
  profile: 'Business updated',
  invite: 'Invitation created',
  terms: 'Subscription updated',
  renew: 'Subscription renewed',
  suspend: 'Subscription suspended',
  resume: 'Subscription resumed',
  payment: 'Payment recorded',
  plan: 'Plan saved',
  reset: 'Password recovery requested',
  revoke: 'Fresh sign-in required',
  changeEmail: 'Sign-in change proposed',
  syncEmail: 'Sign-in email verified',
  cancelEmail: 'Proposal cancelled',
  support: 'Ticket opened',
  resolve: 'Ticket resolved',
  announce: 'Announcement published',
};
