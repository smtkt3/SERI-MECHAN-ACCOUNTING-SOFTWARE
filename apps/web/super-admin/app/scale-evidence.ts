import { z } from 'zod';

const metric = z.int().nonnegative().max(2147483647);
const trial = z.strictObject({
  edition: z.enum(['MY', 'BD']),
  mode: z.enum(['burst', 'paced']),
  users: metric,
  attempts: metric,
  reads: metric,
  acknowledged: metric,
  rejected: metric,
  posted: metric,
  p95Ms: metric,
  readP95Ms: metric,
  readErrors: metric,
  scopeDenied: z.boolean(),
});
const journal = z.strictObject({
  edition: z.enum(['MY', 'BD']),
  expected: metric,
  journals: metric,
  missing: metric,
  mismatch: metric,
  balanced: z.boolean(),
  lines: metric,
});
export const evidenceSchema = z.strictObject({
  kind: z.literal('isolated-demo'),
  at: z.iso.datetime(),
  agencies: metric,
  overlap: z.boolean(),
  spreadMs: metric,
  results: z.array(trial).min(2).max(20),
  ledger: z.array(journal).length(2),
});
export type ScaleEvidence = z.infer<typeof evidenceSchema>;
export function readiness(value: ScaleEvidence) {
  const peak = value.results.filter((r) => r.users === 500 && r.mode === 'burst');
  const reconciled = value.ledger.every(
    (l) =>
      l.expected > 0 &&
      l.expected === l.journals &&
      l.lines === l.expected * 3 &&
      l.mismatch === 0 &&
      l.missing === 0 &&
      l.balanced,
  );
  const intact =
    reconciled &&
    value.ledger.every(
      (l) =>
        value.results.filter((x) => x.edition === l.edition).reduce((n, x) => n + x.users, 0) ===
        l.expected,
    ) &&
    new Set(value.ledger.map((x) => x.edition)).size === 2 &&
    value.results.every(
      (x) =>
        x.users > 0 &&
        x.rejected === 0 &&
        x.users === x.attempts &&
        x.users === x.reads &&
        x.users === x.acknowledged &&
        x.users === x.posted &&
        !x.readErrors &&
        x.scopeDenied,
    );
  const fast = value.results.every(
    (x) => x.p95Ms > 0 && x.p95Ms <= 1000 && x.readP95Ms > 0 && x.readP95Ms <= 300,
  );
  return {
    intact,
    fast,
    complete:
      value.agencies === 500 &&
      value.overlap &&
      value.spreadMs <= 1000 &&
      new Set(peak.map((r) => r.edition)).size === 2 &&
      peak.length === 2,
  };
}
