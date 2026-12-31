// Read only the counters written by local-money-load. Never export identities or raw diagnostics.
import { statSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import assert from 'node:assert/strict';
const file = process.argv[2];
assert.match(basename(file), /^scale[a-zA-Z0-9-]*\.log$/);
const root = join(process.env.LOCALAPPDATA, 'Seri Mechan Accounting');
const log = join(root, 'Expense-workspace-01', 'signin-concurrency', basename(file));
const buffer = readFileSync(log);
const raw = buffer
  .toString(buffer[0] === 255 ? 'utf16le' : 'utf8')
  .replace(/^\uFEFF/, '')
  .split(/\r?\n/);
const rows = raw
  .filter((l) => /^(MY|BD) \{/.test(l))
  .map((line) => ({ ...JSON.parse(line.slice(3)), edition: line.slice(0, 2) }));
const report = {
  kind: 'isolated-demo',
  at: statSync(log).mtime.toISOString(),
  agencies: 500,
  results: [],
  ledger: [],
};
const peak = rows.filter((r) => r.stage === 5);
assert.equal(peak.length, 2);
report.overlap =
  peak.every((x) => x.attempts === 500 && x.firstStart > 0) &&
  Math.max(...peak.map((x) => x.lastStart)) < Math.min(...peak.map((x) => x.firstEnd));
report.spreadMs =
  Math.max(...peak.map((x) => x.lastStart)) - Math.min(...peak.map((x) => x.firstStart));
const clean = (n) => {
  assert.ok(Number.isSafeInteger(n) && n >= 0 && n <= 2147483647);
  return n;
};
for (const edition of ['MY', 'BD']) {
  const items = rows.filter((r) => r.edition === edition);
  assert.ok(
    items.some((r) => r.unchanged === true) &&
      items.some((r) => r.removed === true) &&
      items.some((r) => r.agencies === 250 && r.profiles === 5000),
  );
  const stages = items.filter((x) => x.stage);
  assert.deepEqual(
    stages.map((x) => x.count),
    [25, 50, 125, 250, 500, 500],
  );
  assert.deepEqual(
    stages.map((x) => x.stage),
    [1, 2, 3, 4, 5, 6],
  );
  assert.ok(stages.every((x) => x.attempts > 0 && x.reads > 0));
  const t = items.find((x) => x.reconciliation).reconciliation;
  for (const x of stages) {
    report.results.push({
      edition,
      mode: x.stage === 6 ? 'paced' : 'burst',
      users: clean(x.count),
      attempts: clean(x.attempts),
      reads: clean(x.reads),
      acknowledged: clean(x.success),
      posted: clean(t.perStage.find((y) => y.stage === x.stage).reconciled),
      rejected: clean(x.statuses['429'] ?? 0),
      readErrors: clean(x.readErrors),
      p95Ms: clean(x.postP95),
      readP95Ms: clean(x.readP95),
      scopeDenied: x.denied === 1,
    });
  }
  report.ledger.push({
    edition,
    expected: clean(t.expected),
    journals: clean(t.journals),
    lines: clean(t.lineDelta),
    missing: clean(t.missing),
    mismatch: clean(t.mismatch),
    balanced:
      t.balanced === true &&
      t.operations === t.journals &&
      t.journals === t.payments + t.receipts &&
      t.journals === t.uniqueNumbers &&
      t.journalDelta === t.journals &&
      t.authorizationDelta === t.journals &&
      t.otherTickets === 0,
  });
}
report.results.sort(
  (a, b) => a.users - b.users || a.mode.localeCompare(b.mode) || a.edition.localeCompare(b.edition),
);
const output = JSON.stringify(report, null, 2) + '\n';
const folder = join(root, 'Subscriber CLI');
if (existsSync(folder)) {
  const dest = join(folder, 'scale-demo.json');
  writeFileSync(dest + '.new', output);
  renameSync(dest + '.new', dest);
}
writeFileSync(new URL('scale-results.json', import.meta.url), output);
