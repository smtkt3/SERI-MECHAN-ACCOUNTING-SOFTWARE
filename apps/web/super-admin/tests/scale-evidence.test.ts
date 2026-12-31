import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Performance } from '../app/performance-panel';
import { describe, it, expect } from 'vitest';
import { readiness, evidenceSchema } from '../app/scale-evidence';
const report = {
  kind: 'isolated-demo',
  at: '2026-12-29T00:00:00Z',
  agencies: 500,
  overlap: true,
  spreadMs: 20,
  results: ['MY', 'BD'].map((edition) => ({
    edition,
    mode: 'burst',
    attempts: 500,
    reads: 500,
    acknowledged: 500,
    rejected: 0,
    users: 500,
    posted: 500,
    readErrors: 0,
    p95Ms: 900,
    readP95Ms: 250,
    scopeDenied: true,
  })),
  ledger: ['MY', 'BD'].map((edition) => ({
    edition,
    expected: 500,
    journals: 500,
    lines: 1500,
    missing: 0,
    mismatch: 0,
    balanced: true,
  })),
};
describe('Owner-only demo evidence', () => {
  it('rejects extra fields and separates integrity from speed', () => {
    expect(evidenceSchema.safeParse({ ...report, token: 'unexpected' }).success).toBe(false);
    const valid = evidenceSchema.parse(report);
    expect(readiness(valid)).toEqual({ intact: true, fast: true, complete: true });
    requiredFixture(valid.results[0]).p95Ms = 1001;
    expect(readiness(valid)).toMatchObject({ intact: true, fast: false });
    requiredFixture(valid.ledger[0]).mismatch = 1;
    expect(readiness(valid).intact).toBe(false);
  });
  it('requires simultaneous demand and totals for both ledgers', () => {
    const d = evidenceSchema.parse(report);
    expect(readiness({ ...d, overlap: false }).complete).toBe(false);
    expect(readiness({ ...d, spreadMs: 1500 }).complete).toBe(false);
    requiredFixture(d.results[0]).rejected = 1;
    expect(readiness(d).intact).toBe(false);
  });
  it('cannot count one country twice', () => {
    const valid = evidenceSchema.parse(report);
    requiredFixture(valid.results[0]).edition = 'BD';
    expect(readiness(valid).complete).toBe(false);
  });
});

it('renders both editions and warns on an uncertain response without mislabelling the ledger', () => {
  const evidence = evidenceSchema.parse(report);
  requiredFixture(evidence.results[0]).acknowledged = 499;
  const html = renderToStaticMarkup(
    createElement(Performance, {
      info: {
        performance: { active: 1, requests: 2, p95Ms: 500, pending: 0, errors: 0, evidence },
      },
    }),
  );
  for (const text of ['Malaysia', 'Bangladesh', 'Review failures', '499', '500', 'Reconcile'])
    expect(html).toContain(text);
  expect(html).not.toContain('Demo targets met');
  expect(renderToStaticMarkup(createElement(Performance, { info: {} }))).toBe('');
});
function requiredFixture<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Missing required fixture');
  return value;
}
