// Offline companion to scale-report. Numeric fields only, no requests, no customer records.
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const here = (f) => new URL(f, import.meta.url);
const number = (value) => {
  assert.ok(Number.isSafeInteger(value) && value >= 0);
  return value.toLocaleString('en-US');
};
const results = ['scale-results.json', 'scale-baseline.json'].map((f) =>
  JSON.parse(readFileSync(here(f), 'utf8')),
);
const grouped = (entry, mode, users) =>
  entry.results.filter((x) => x.users === users && x.mode === mode);
const sum = (rows, key) => rows.reduce((total, r) => total + r[key], 0);
const detail = (r, i) => {
  const peak = grouped(r, 'burst', 500),
    paced = grouped(r, 'paced', 500);
  const clock = new Date(r.at).toISOString().slice(0, 16).replace('T', ' ');
  const stat = (label, value, unit) =>
    '<div><small>' + label + '</small><b>' + number(value) + '</b>' + unit + '</div>';
  const lines = r.ledger
    .map(
      (x) =>
        '<p><b>' +
        (x.edition === 'MY' ? 'MYR' : 'BDT') +
        '</b> &nbsp; ' +
        number(x.journals) +
        ' journals · ' +
        number(x.lines) +
        ' lines · ' +
        number(x.missing) +
        ' absent · ' +
        number(x.mismatch) +
        ' mismatched · ' +
        (x.balanced ? 'balanced' : 'review required') +
        '</p>',
    )
    .join('');
  const rows = r.results
    .map(
      (x) =>
        '<tr><th>' +
        (x.edition === 'MY' ? 'Malaysia' : 'Bangladesh') +
        '</th><td>' +
        (x.mode === 'paced' ? 'Paced' : 'Burst') +
        '</td>' +
        [
          x.users,
          x.attempts,
          x.acknowledged,
          x.posted,
          x.rejected,
          x.attempts - x.rejected - x.acknowledged,
          x.p95Ms,
          x.readP95Ms,
          x.readErrors,
        ]
          .map((n) => '<td>' + number(n) + '</td>')
          .join('') +
        '<td>' +
        (x.scopeDenied ? 'Blocked' : 'Inconclusive') +
        '</td></tr>',
    )
    .join('');
  return (
    '<section><small>' +
    clock +
    ' UTC</small><h2>' +
    (i ? 'Baseline · 8 connections per API' : 'Combined scope setup · 4 connections per API') +
    '</h2><article>' +
    stat('Burst · ledger', sum(peak, 'posted'), 'of 1,000') +
    stat('Paced · ledger', sum(paced, 'posted'), 'of 1,000') +
    stat('Burst · HTTP 429', sum(peak, 'rejected'), 'busy responses') +
    stat('Dispatch window', r.spreadMs, 'ms') +
    '</article>' +
    '<div class="scroll" tabindex="0"><table><thead><tr>' +
    [
      'Edition',
      'Mode',
      'Users',
      'Sent',
      'Confirmed',
      'Ledger',
      'Busy',
      'Other failures',
      'Post p95¹',
      'Read p95¹',
      'Read errors',
      'Cross-agency probe',
    ]
      .map((x) => '<th>' + x + '</th>')
      .join('') +
    '</tr></thead><tbody>' +
    rows +
    '</tbody></table></div>' +
    lines +
    '<small>¹ Milliseconds, including unsuccessful requests. ' +
    (r.overlap ? 'Peak request batches overlapped.' : 'Overlap unconfirmed.') +
    '</small></section>'
  );
};
writeFileSync(
  here('scale-review.html'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Seri Mechan · Capacity review</title>
<style>body{font:15px/1.45 system-ui;background:#f2f6fa;color:#102b3e;margin:auto;padding:4vw;max-width:1260px}header{color:#087061;font-weight:650}h1{font-size:clamp(26px,4vw,38px);letter-spacing:-.04em;margin:.3em 0}h2{letter-spacing:-.03em;font-size:21px;margin:6px 0 18px}p{max-width:92ch}section{background:white;border:1px solid #dae5ed;padding:clamp(12px,2vw,28px);border-radius:16px;margin:24px 0}article{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}article div{padding:14px 18px;background:#f3f7fa;border-radius:10px;font-size:13px}small{display:block;color:#506678;font-size:13px}article b{font-size:26px;display:block}table{width:100%;font-size:13px;white-space:nowrap;border-collapse:collapse;font-variant-numeric:tabular-nums}.scroll{overflow:auto;margin:20px 0}th,td{padding:11px 9px;border-bottom:1px solid #dce6ed;text-align:right}th:first-child{text-align:left}thead{background:#133245;color:white}tbody tr:nth-child(even){background:#f5f9fb}td:nth-child(6){color:#04645a;font-weight:700}td:nth-child(7),td:nth-child(8){color:#984715}@media print{section{break-inside:avoid}th,td{padding:4px;font-size:8px}.scroll{overflow:visible}}</style></head>
<body><header>Seri Mechan &nbsp; / &nbsp; Engineering review &nbsp; / &nbsp; Synthetic data</header><h1>Capacity across 500 demo agencies</h1>
<p><b>Hold the 1,000-user rollout.</b> Both editions must confirm and reconcile every submission. The targets are 1,000 ms for posting and 300 ms for permission reads at the 95th percentile.</p>
<p>Each edition ran two API processes. The peak used 500 staff identities per edition. The paced test spread new submissions over 150 seconds. Compare confirmed responses with posted journals before retrying any payment.</p>
${results.map(detail).join('')}
${results[0].at === '2026-12-29T10:57:09.374Z' ? `<section><h2>Recovery and mixed traffic</h2><p><b>22 postings lacked a success response.</b> During the 250-user stage, 2 Malaysian and 20 Bangladesh journals committed without a success response. Check the original operation before resubmitting.</p><p>Across the six stages with four connections, all 1,836 posted journals balanced. The paced run posted all 1,000, although Bangladesh exceeded the posting time target.</p><p>A separate mixed run attempted 50 writes alongside 950 permission reads. One write and ten reads succeeded. The generator took 31 seconds to start the batches, so simultaneous demand was unconfirmed. Both cross-agency probes timed out.</p></section>` : ''}
<p>These are isolated API tests on a shared workstation. They do not certify production capacity, browser login speed or hosted subscriber access. A timed-out access check is inconclusive.</p></body></html>`,
);
