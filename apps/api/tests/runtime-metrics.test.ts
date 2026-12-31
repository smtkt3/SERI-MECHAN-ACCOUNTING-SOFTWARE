import { afterEach, describe, expect, it, vi } from 'vitest';
import { RuntimeMetrics } from '../src/core/runtime-metrics';

const company = { tenantId: 'test', companyId: 'a', scopeLevel: 'company' };
describe('Developer Hub tenant boundaries and aggregation', () => {
  it('separates active staff counts by agency, excludes failures from presence and ages out the sample', () => {
    vi.useFakeTimers();
    const m = new RuntimeMetrics();
    for (const userId of ['one', 'one', 'two'])
      m.request({ ...company, userId }, 'GET', '/api/v1/me/permissions', 200, 25, '');
    m.request(
      { ...company, userId: 'blocked' },
      'POST',
      '/api/v1/accounting/journal-workflows/direct',
      503,
      600,
      '',
    );
    expect(m.agency('test')).toMatchObject({
      users: 2,
      requests: 4,
      errors: 1,
      postingFailures: 1,
    });
    expect(m.agency('other').users).toBe(0);
    vi.advanceTimersByTime(16 * 60000);
    expect(m.agency('test').users).toBe(0);
  });
  afterEach(() => vi.useRealTimers());

  it('keeps separate company samples and never stores query strings or non-UUID identifiers', () => {
    const metrics = new RuntimeMetrics();
    metrics.request(company, 'GET', '/api/v1/example?search=sensitive', 400, 1, 'sensitive');
    metrics.request(company, 'GET', '/api/v1/example/:id', 422, 820, 'sensitive');
    metrics.request({ ...company, branchId: 'x' }, 'GET', '/api/v1/other', 403, 800, 'bad');
    metrics.transaction(company, 38, true);
    const result = metrics.snapshot(company);
    expect(result.requests).toEqual({ count: 1, p95Ms: 820, failed: 1, slow: 1 });
    expect(result.transactions.count).toBe(1);
    expect(result.recentErrors[0]?.operation).toBe('GET /example/:id');
    expect(JSON.stringify(result)).not.toContain('sensitive');
    expect(metrics.snapshot({ ...company, companyId: 'b' }).requests.count).toBe(0);
    expect(metrics.snapshot({ ...company, tenantId: 'other' }).transactions.count).toBe(0);
  });

  it('limits per-process samples, tracks successful and unsuccessful claims separately and expires old samples', () => {
    vi.useFakeTimers();
    const metrics = new RuntimeMetrics();
    for (let i = 0; i < 560; i++)
      metrics.request(
        company,
        'POST',
        '/api/v1/operations/calendar/worker/claim',
        200,
        30,
        'worker',
      );
    const success = metrics.snapshot(company);
    expect(success.requests.count).toBe(success.sampleLimit);
    expect(success.lastReminderPoll).toBeTruthy();
    vi.advanceTimersByTime(1000);
    metrics.request(
      company,
      'POST',
      '/api/v1/operations/calendar/worker/claim',
      503,
      1200,
      'worker',
    );
    const failure = metrics.snapshot(company);
    expect(failure.lastReminderPoll).toBe(success.lastReminderPoll);
    expect(failure.lastReminderFailure).toBeTruthy();
    vi.advanceTimersByTime(16 * 60 * 1000);
    expect(metrics.snapshot(company).requests.count).toBe(0);
  });
});
