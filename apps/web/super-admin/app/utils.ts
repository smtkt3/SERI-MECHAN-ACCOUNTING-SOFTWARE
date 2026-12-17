import type { CompanyEdition, Subscriber, SubscriptionOverview } from '@erp/contracts';
export const accountingSignIn = 'https://localhost:54877/sign-in';
export const agencyCustomPlan = 'Agency Custom';
export const isAgencyCustomPlan = (name: string) =>
  name.trim().toLowerCase() === agencyCustomPlan.toLowerCase();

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
export const bytesPerMiB = 1_048_576;
const bytesPerGB = 1_000_000_000;
const maxFileLimitMiB = 1_048_576;
const storageFormat = new Intl.NumberFormat('en-MY', { maximumFractionDigits: 2 });
const smallStorageFormat = new Intl.NumberFormat('en-MY', { maximumFractionDigits: 3 });

export function formatStorageGB(bytes: number) {
  const format = bytes < 10_000_000 ? smallStorageFormat : storageFormat;
  return format.format(bytes / bytesPerGB) + ' GB';
}

function roundedMiB(input: string) {
  const [whole = '', fraction = ''] = input.split('.');
  const bytes = BigInt(whole + fraction.padEnd(3, '0')) * 1_000_000n;
  const unit = BigInt(bytesPerMiB);
  return (bytes + unit / 2n) / unit;
}

export function fileLimitInputGB(storageMiB: number | null | undefined) {
  if (storageMiB === null || storageMiB === undefined) return '';
  const gb = (storageMiB * bytesPerMiB) / bytesPerGB;
  // Prefer a shorter value such as 20 when it saves back to the exact existing limit.
  for (const decimals of [0, 1, 2]) {
    const candidate = gb.toFixed(decimals);
    if (roundedMiB(candidate) === BigInt(storageMiB)) return candidate;
  }
  // Three decimal places in GB can represent every whole-MiB limit on round trip.
  return gb.toFixed(3);
}

export const maxFileLimitGB = fileLimitInputGB(maxFileLimitMiB);

export function parseFileLimitMiB(input: string) {
  if (input === '') return null;
  const error =
    'Enter a file limit from 0.001 to ' + maxFileLimitGB + ' GB with up to three decimals.';
  if (!/^(\d{1,4}(\.\d{1,3})?|\.\d{1,3})$/.test(input)) throw Error(error);
  const mib = roundedMiB(input);
  if (mib < 1n || mib > BigInt(maxFileLimitMiB)) throw Error(error);
  return Number(mib);
}

export function fileLimitLabel(storageMiB: number | null | undefined) {
  return storageMiB === null || storageMiB === undefined
    ? 'No file limit'
    : formatStorageGB(storageMiB * bytesPerMiB);
}

export const day = (value: string, edition?: CompanyEdition) =>
  new Date(value).toLocaleDateString('en-GB', {
    timeZone: country(edition).zone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
export const days = (d: string, today: string) =>
  Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
export function termEnd(start: string, cycle: string, trial: boolean, trialDays = 14) {
  if (!start) return '';
  const date = new Date(start + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime())) return '';
  if (trial) date.setUTCDate(date.getUTCDate() + trialDays - 1);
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
export function expiry(b: Subscriber, today: string, warningDays = 30) {
  return !b.suspended && days(b.end, today) >= 0 && days(b.end, today) <= warningDays;
}
export const labels: Record<string, string> = {
  settings: 'Settings updated',
  teamInvite: 'Administrator invited',
  teamChange: 'Team access updated',
  backupEvidence: 'Backup evidence recorded',
  inviteAccepted: 'Invitation accepted by provider',
  inviteFailed: 'Invitation declined',
  inviteUnknown: 'Invitation status uncertain',
  resetAccepted: 'Recovery accepted by provider',
  resetFailed: 'Recovery declined',
  resetUnknown: 'Recovery status uncertain',
  create: 'Business created',
  profile: 'Business updated',
  invite: 'Invitation created',
  terms: 'Subscription updated',
  capacity: 'Capacity updated',
  staffAccess: 'Staff access updated',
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
