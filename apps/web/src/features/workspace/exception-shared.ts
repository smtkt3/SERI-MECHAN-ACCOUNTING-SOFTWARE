import { transactionLabel } from '@erp/contracts';
import type {
  ExceptionAction,
  ExceptionRow,
  ExceptionScanResult,
  ExceptionSummary,
} from '@erp/contracts';
import { accountingDay, eventTime, summaryMoney } from '@/shared/format';

export const exceptionPath = 'operations/exceptions';
export const exceptionPermission = 'operations.exceptions.read';
export const exceptionRefreshInterval = 15_000;

export const dispositionLabels: Record<NonNullable<ExceptionRow['disposition']>, string> = {
  verified: 'Verified closure',
  accepted_risk: 'Accepted risk',
  cancelled: 'Cancelled case',
};

export const sourceConditionLabels: Record<ExceptionRow['sourceCondition'], string> = {
  active: 'Active source requiring follow-up',
  cleared: 'Source verified cleared',
  unavailable: 'Source unavailable',
};

export const coverageLabels: Record<ExceptionSummary['detectors'][number]['state'], string> = {
  not_scanned: 'Never scanned',
  incomplete: 'Scan in progress or incomplete',
  current: 'Successfully completed',
  partial: 'Partially unavailable',
  unavailable: 'Source unavailable',
  failed: 'Scan failed',
  stale: 'Coverage is stale',
};

export const scanLabels: Record<ExceptionScanResult['state'], string> = {
  busy: 'Another source scan is running',
  incomplete: 'More source records remain',
  complete: 'Source scan complete',
  partial: 'Source scan partially unavailable',
  failed: 'Source scan failed',
};
export const exceptionViews = [
  ['all', 'Needs Action'],
  ['my', 'My Tasks'],
  ['verification', 'Pending Review'],
  ['resolved', 'History'],
  ['unassigned', 'Unassigned'],
  ['snoozed', 'Snoozed'],
] as const;

export const exceptionActions: Record<ExceptionAction['action'], string> = {
  assign: 'Assign or reassign',
  claim: 'Claim task',
  start: 'Start investigation',
  comment: 'Add note',
  snooze: 'Snooze',
  request_verification: 'Request verification',
  resolve: 'Verify and resolve',
  accept_risk: 'Accept risk',
  reopen: 'Reopen task',
  cancel: 'Cancel invalid case',
};

export function label(value: string) {
  const result = value.replaceAll('_', ' ').replaceAll('-', ' ');
  return (result[0]?.toUpperCase() ?? '') + result.slice(1);
}

export function exceptionStatus(row: Pick<ExceptionRow, 'disposition' | 'status'>) {
  return row.disposition ? dispositionLabels[row.disposition] : label(row.status);
}

export function relatedDocumentLabel(
  row: Pick<ExceptionRow, 'sourceReference' | 'sourceType' | 'sourceLinkKind'>,
) {
  const source = transactionLabel(row.sourceType);
  if (row.sourceReference) return row.sourceReference;
  if (row.sourceLinkKind === 'record') return source;
  return row.sourceLinkKind === 'workspace' ? source + ' workspace' : source;
}

export function exceptionDate(value: string | null | undefined, timezone: string) {
  if (!value) return '—';
  return value.length === 10 ? accountingDay(value) : eventTime(value, timezone);
}

export function exceptionAmount({ amount, currency }: Pick<ExceptionRow, 'amount' | 'currency'>) {
  return amount === null || !currency ? '—' : currency + ' ' + summaryMoney(amount, currency);
}

export function sourceLink(base: string, subpath: string | null) {
  if (!subpath) return undefined;
  const [route] = subpath.split('?');
  if (!route || !/^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\/?$/i.test(route)) return undefined;
  return base + subpath;
}

export function companyDateInput(value: string | null, timezone: string) {
  if (!value) return '';
  if (value.length === 10) return value + 'T09:00';
  const parts = new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return (
    get('year') + '-' + get('month') + '-' + get('day') + 'T' + get('hour') + ':' + get('minute')
  );
}

// Native datetime-local values have no timezone. Interpret them in the company's calendar.
export function companyDateInstant(value: string, timezone: string) {
  if (!value) return undefined;
  const intended = Date.parse(value + 'Z');
  if (!Number.isFinite(intended)) throw new Error('Choose a valid date and time.');
  let estimate = intended;
  for (let attempt = 0; attempt < 4; attempt++) {
    const guess = new Date(estimate).toISOString();
    const observed = companyDateInput(guess, timezone);
    if (observed === value) return guess;
    estimate += intended - Date.parse(observed + 'Z');
  }
  throw new Error('That local time is unavailable. Choose a different time.');
}
