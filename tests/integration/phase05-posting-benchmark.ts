import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import type { JournalPostingReceipt, PostingCommandInput } from '@erp/accounting-engine';
import type { Pool } from 'pg';
import { expect } from 'vitest';

export const benchmarkApplicationName = 'phase05a-bounded-posting';

interface BenchmarkCompany {
  readonly companyId: string;
  prepare(
    lineCount: number,
    count: number,
    warmup: boolean,
  ): Promise<readonly PostingCommandInput[]>;
  post(command: PostingCommandInput): Promise<JournalPostingReceipt>;
}

const callersList = [1, 4, 8];
const lineCounts = [2, 32];
const eventsPerCase = 24;
const warmupPerShape = 2;

export async function runPhase05PostingBenchmark(
  admin: Pool,
  companies: readonly [BenchmarkCompany, BenchmarkCompany],
) {
  const environment = (
    await admin.query(
      "SELECT current_setting('server_version') AS postgres, current_setting('max_connections') AS server_connections",
    )
  ).rows[0];
  process.stdout.write(
    'phase05a-benchmark-environment ' +
      JSON.stringify({
        ...environment,
        node: process.version,
        nodePlatform: process.platform,
        arch: process.arch,
        poolSize: 10,
        eventsPerCase,
        warmupPerShape,
        waitSampleMs: 10,
      }) +
      '\n',
  );
  for (const company of companies) {
    for (const lines of lineCounts) {
      for (const input of await company.prepare(lines, warmupPerShape, true))
        await company.post(input);
    }
  }

  const receipts = new Set<string>();
  for (const lines of lineCounts) {
    for (const callers of callersList) {
      for (const distribution of ['one-company', 'two-companies']) {
        const single = distribution === 'one-company';
        const first = await companies[0].prepare(
          lines,
          single ? eventsPerCase : eventsPerCase / 2,
          false,
        );
        const second = single ? [] : await companies[1].prepare(lines, eventsPerCase / 2, false);
        const jobs = first.flatMap((input, index) => {
          const other = second[index];
          return other
            ? [
                { company: companies[0], input },
                { company: companies[1], input: other },
              ]
            : [{ company: companies[0], input }];
        });
        expect(jobs).toHaveLength(eventsPerCase);
        let running = true;
        let samples = 0;
        let samplesWithWait = 0;
        let peakLockWaiters = 0;
        let peakAdvisoryWaiters = 0;
        const latencies: number[] = [];
        const errors: Record<string, number> = {};
        const sample = async () => {
          while (running) {
            const waiters = (
              await admin.query<{ locks: number; advisory: number }>(
                `SELECT count(*) FILTER(WHERE wait_event_type='Lock')::int AS locks,
                count(*) FILTER(WHERE wait_event_type='Lock' AND wait_event='advisory')::int AS advisory
                FROM pg_stat_activity WHERE application_name=$1`,
                [benchmarkApplicationName],
              )
            ).rows[0];
            if (waiters) {
              samples++;
              if (waiters.locks > 0) samplesWithWait++;
              peakLockWaiters = Math.max(peakLockWaiters, waiters.locks);
              peakAdvisoryWaiters = Math.max(peakAdvisoryWaiters, waiters.advisory);
            }
            await setTimeout(10);
          }
        };
        const observation = sample().then(
          () => null,
          (error: unknown) => new Error('Benchmark lock sampling failed', { cause: error }),
        );
        const started = performance.now();
        let cursor = 0;
        try {
          await Promise.all(
            Array.from({ length: callers }, async () => {
              for (;;) {
                const job = jobs[cursor++];
                if (!job) return;
                const begin = performance.now();
                try {
                  const result = await job.company.post(job.input);
                  const elapsed = performance.now() - begin;
                  if (result.replayed || result.lines.length !== lines)
                    throw new Error('Unexpected benchmark receipt');
                  const numberKey = job.company.companyId + ':' + result.journalNumber;
                  if (receipts.has(numberKey)) throw new Error('Duplicated company journal number');
                  receipts.add(numberKey);
                  latencies.push(elapsed);
                } catch (error) {
                  const code =
                    error && typeof error === 'object' && 'code' in error
                      ? String(error.code)
                      : 'UNEXPECTED';
                  errors[code] = (errors[code] ?? 0) + 1;
                }
              }
            }),
          );
        } finally {
          running = false;
        }
        const elapsed = performance.now() - started;
        const samplerFailure = await observation;
        if (samplerFailure) throw samplerFailure;
        latencies.sort((a, b) => a - b);
        const percentile = (p: number) =>
          latencies[Math.ceil(latencies.length * p) - 1]?.toFixed(2) ?? null;
        process.stdout.write(
          'phase05a-benchmark-case ' +
            JSON.stringify({
              lines,
              callers,
              distribution,
              submitted: jobs.length,
              committed: latencies.length,
              journalsPerSecond: (latencies.length / (elapsed / 1000)).toFixed(2),
              p50Ms: percentile(0.5),
              p95Ms: percentile(0.95),
              peakLockWaiters,
              peakAdvisoryWaiters,
              samples,
              samplesWithWait,
              timeoutsOrAborts: errors.POSTING_TRANSACTION_ABORTED ?? 0,
              retries: 0,
              errors,
            }) +
            '\n',
        );
        expect(errors).toEqual({});
        expect(latencies).toHaveLength(eventsPerCase);
      }
    }
  }
  const total = callersList.length * lineCounts.length * 2 * eventsPerCase;
  const verified = await admin.query(
    `WITH x AS (
        SELECT j.id,j.company_id,j.journal_number,
          count(l.id) AS lines, sum(l.base_debit) AS debit, sum(l.base_credit) AS credit
        FROM accounting.journal_entries j JOIN accounting.journal_lines l
          ON (j.tenant_id,j.company_id,j.id)=(l.tenant_id,l.company_id,l.journal_id)
        WHERE j.source_module='synthetic_benchmark'
        GROUP BY j.id
      )
      SELECT count(*)::int AS count, count(DISTINCT (company_id,journal_number))::int AS numbered,
             count(*) FILTER(WHERE lines IN (2,32) AND debit=credit AND debit>0)::int AS balanced
      FROM x`,
  );
  expect(verified.rows).toEqual([{ count: total, numbered: total, balanced: total }]);
  expect(receipts.size).toBe(total);
}
