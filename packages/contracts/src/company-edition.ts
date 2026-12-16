import { z } from 'zod';

// A company binding is resolved by the API. Country defaults never grant
// subscriber access or enable a tax policy.
export const companyEditionSchema = z.enum(['MY', 'BD']);
export type CompanyEdition = z.output<typeof companyEditionSchema>;
export const companyLocaleSchema = z.discriminatedUnion('edition', [
  z.strictObject({
    edition: z.literal('MY'),
    baseCurrency: z.literal('MYR'),
    timezone: z.literal('Asia/Kuala_Lumpur'),
  }),
  z.strictObject({
    edition: z.literal('BD'),
    baseCurrency: z.literal('BDT'),
    timezone: z.literal('Asia/Dhaka'),
  }),
]);
export type CompanyLocale = z.output<typeof companyLocaleSchema>;

// Published editions are an independent allowlist. Adding an edition to
// the local API must never make it available for subscriptions implicitly.
export const subscriberEditionSchema = companyEditionSchema.extract(['MY']);

// ADR-043. Only these exact company routes are shared with the local records
// view. A report search uses POST but cannot issue a document or journal.
const ticket = 'travel/ticketing/';
const readPaths = new Set([
  'me',
  'me/permissions',
  'me/companies',
  ...[
    'lookups',
    'masters',
    'masters/routine',
    'masters/receipt-options',
    'documents',
    'reports/dashboard',
    'reports/ticket-issuance',
    'reports/receivables',
    'reports/payables',
    'cash-customers',
  ].map((path) => ticket + path),
]);
const searchPaths = new Set(
  ['sales-register', 'cash-customers/search', 'cash-customers/phone'].map((path) => ticket + path),
);
export function dhakaRecordOperation(method: string, path: string, companyId: string) {
  if (method === 'GET' && (readPaths.has(path) || path === 'companies/' + companyId)) return 'read';
  if (!path.startsWith(ticket)) return null;
  if (method === 'POST' && searchPaths.has(path)) return 'search';
  const parts = path.slice(ticket.length).split('/');
  const [section, id, suffix] = parts;
  if (
    parts.length === 1 &&
    ((method === 'POST' && (section === 'masters' || section === 'parties')) ||
      (method === 'PATCH' && section === 'masters'))
  )
    return 'directory';
  if (parts.length === 2 && z.uuid().safeParse(id).success) {
    if (method === 'GET' && ['documents', 'statements', 'cash-customers'].includes(section ?? ''))
      return 'read';
    if (method === 'PATCH' && section === 'parties') return 'directory';
  }
  if (method === 'GET' && parts.length === 3) {
    if (section === 'masters' && id === 'operations' && z.uuid().safeParse(suffix).success)
      return 'read';
    if (section === 'parties' && z.uuid().safeParse(id).success && suffix === 'profile')
      return 'read';
  }
  return null;
}
