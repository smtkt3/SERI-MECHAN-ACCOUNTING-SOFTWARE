import { z } from 'zod';

export const BSP_MAX_BYTES = 160_000;
export const bspKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
export const bspFileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/);
const directory = z
  .string()
  .max(200)
  .regex(/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/);
export const bspFeedConfig = z.strictObject({
  publisher: bspKey,
  feed: bspKey,
  agency: bspKey,
  source: z
    .string()
    .min(8)
    .max(87)
    .regex(/^(master:|legacy:).+/),
  host: z
    .string()
    .max(253)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/),
  port: z.int().min(1).max(65535),
  directory,
  suffix: z.string().regex(/^\.[a-zA-Z0-9]{1,10}$/),
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
  secretRef: z.string().regex(/^BSP_SFTP_[A-Z0-9_]{1,50}$/),
  authMode: z.enum(['private-key', 'password']),
  parser: z.enum(['unsupported', 'synthetic-v1']),
  completion: z.enum(['unverified', 'sha256-marker']),
  encryption: z.enum(['none', 'requires-decryption']),
  pollSeconds: z.int().min(15).max(86400),
  overlapDays: z.int().min(1).max(366),
  enabled: z.boolean(),
});
export function isOwnedBspFixture(feed: BspFeed) {
  return (
    ['127.0.0.1', 'localhost'].includes(feed.host) &&
    feed.publisher === 'LOCAL' &&
    feed.feed === 'TEST' &&
    feed.agency === 'SYNTHETIC'
  );
}
export type BspFeed = z.infer<typeof bspFeedConfig>;
export const bspConfigCommand = z.strictObject({
  version: z.int().nonnegative(),
  config: bspFeedConfig,
});
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const bytes = z
  .base64()
  .min(4)
  .max(Math.ceil(BSP_MAX_BYTES / 3) * 4);
export const bspUpload = z.strictObject({ version: z.int().positive(), name: bspFileName, bytes });
export const bspLease = z.strictObject({ version: z.int().positive(), leaseId: z.uuid() });
export const bspPollEnd = bspLease.extend({
  cursor: z.union([z.literal(''), bspFileName]),
  healthy: z.boolean(),
});
export interface BspClaim {
  version: number;
  leaseId: string;
  cursor: string;
  config: BspFeed;
}
export const bspDelivery = bspUpload.extend({
  leaseId: z.uuid(),
  modified: z.int().nonnegative(),
  marker: digest.nullable(),
});
export const bspAttempt = z.strictObject({
  leaseId: z.uuid(),
  version: z.int().positive(),
  name: bspFileName.optional(),
  outcome: z.enum([
    'connected',
    'interrupted',
    'auth-failed',
    'host-key-failed',
    'config-invalid',
    'file-changing',
    'too-large',
    'unsafe-file',
    'incomplete',
    'storage-unavailable',
    'directory-limit',
    'retry-required',
    'parse-failed',
  ]),
});
export const bspRow = z.strictObject({
  event: bspKey,
  kind: z.enum(['sale', 'refund', 'debit-memo', 'credit-memo']),
  ticket: z.string().regex(/^\d{13}$/),
  issuer: z.string().regex(/^[A-Z0-9]{2,3}$/),
  coupon: bspKey,
  document: bspKey,
  date: z.iso.date(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  amount: z
    .string()
    .regex(/^-?(?:0|[1-9]\d{0,14})\.\d{4}$/)
    .refine((x) => x !== '-0.0000'),
});
export const bspDocument = z.strictObject({
  format: z.literal('synthetic-v1'),
  publisher: bspKey,
  feed: bspKey,
  agency: bspKey,
  cycle: bspKey,
  document: bspKey,
  revision: z.int().min(1).max(100000),
  periodFrom: z.iso.date(),
  periodTo: z.iso.date(),
  rows: z.array(bspRow).min(1).max(128),
  count: z.int(),
  totals: z.record(z.string().regex(/^[A-Z]{3}$/), z.string().max(25)),
});
export function decodeBspOriginal(bytes: Uint8Array) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const json: unknown = JSON.parse(text);
  // The fixture grammar permits inter-token whitespace. Reject duplicate keys and
  // noncanonical escapes, which could conceal another agency in the original.
  const compact = text.replace(/"(?:\\.|[^"\\])*"|\s+/g, (token) =>
    token.startsWith('"') ? token : '',
  );
  if (JSON.stringify(json) !== compact) throw Error('Ambiguous synthetic JSON encoding');
  return bspDocument.parse(json);
}
export type BspDocument = z.infer<typeof bspDocument>;
export const bspReason = z.enum([
  'unsupported-format',
  'pending-completion',
  'unsupported-encryption',
  'unverified-scope',
  'invalid-layout',
  'control-total',
  'conflicting-revision',
  'missing-predecessor',
  'overlap-conflict',
]);
export const bspResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('parsed'), statement: bspDocument }),
  z.strictObject({ state: z.literal('quarantined'), reason: bspReason }),
]);
export const bspFinish = z.strictObject({ attempt: z.uuid(), digest, result: bspResult });
export const bspReview = z.strictObject({
  commandId: z.uuid(),
  revision: z.uuid(),
  snapshot: digest,
  decision: z.enum(['accept', 'flag']),
  reason: z.string().trim().min(4).max(240),
});
export const bspMatch = z.strictObject({
  event: bspKey,
  ticket: z.string(),
  kind: z.string(),
  currency: z.string(),
  amount: z.string(),
  book: z.string().nullable(),
  difference: z.string().nullable(),
  sourceId: z.string().nullable(),
  sourceVersion: z.string().nullable(),
  outcome: z.enum([
    'matched',
    'unmatched',
    'ambiguous',
    'source-coverage-conflict',
    'amount-difference',
    'currency-difference',
    'date-difference',
  ]),
});
export type BspMatch = z.infer<typeof bspMatch>;
export interface BspOverview {
  receiver: {
    failures: number;
    nextPollAt: string | null;
    pauseReason: string | null;
    leasedUntil: string | null;
  } | null;
  config: BspFeed | null;
  version: number;
  lastAttempt: string | null;
  lastIntake: string | null;
  attempts: {
    id: string;
    name: string | null;
    channel: string;
    status: string;
    at: string;
    digest: string | null;
  }[];
  revisions: {
    id: string;
    document: string;
    cycle: string;
    number: number;
    state: string;
    at: string;
  }[];
}
export interface BspDetail {
  id: string;
  document: string;
  number: number;
  previous: string | null;
  snapshot: string;
  current: boolean;
  matches: BspMatch[];
  validation: string | null;
  coverage: {
    sourceId: string;
    events: string[];
    currency: string;
    cost: string;
    claims: Record<string, string>;
  }[];
  decisions: (BspDecisionRecord & { stale: boolean })[];
}

export interface BspDecisionRecord {
  id: string;
  actor: string;
  commandId: string | null;
  snapshot: string;
  revision: string;
  decision: string;
  reason: string;
  at: string;
}
export interface BspReviewResult {
  outcome: 'recorded' | 'replayed';
  record: BspDecisionRecord;
}
