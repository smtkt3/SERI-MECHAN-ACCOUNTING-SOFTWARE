import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type * as FileSystem from 'node:fs/promises';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarHealth } from '../src/calendar-health';
import { CalendarReminderWorker } from '../src/calendar-reminder-worker.service';

const files = vi.hoisted(() => ({
  link: vi.fn(async (_temporary: string, _target: string) => undefined),
  mkdir: vi.fn(async () => undefined),
  unlink: vi.fn(async () => undefined),
  writeFile: vi.fn(async (_temporary: string, _message: string) => undefined),
}));
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FileSystem>()),
  ...files,
}));

const origin = 'http://127.0.0.1:3417';
const approvalPath = origin + '/api/v1/accounting/payment-approvals/worker/';
const calendarPath = origin + '/api/v1/operations/calendar/worker/';
const relay = {
  apiOrigin: origin,
  authOrigin: origin,
  tenantId: randomUUID(),
  companyId: randomUUID(),
  email: 'test@example.invalid',
  password: randomUUID(),
  publishableKey: randomUUID(),
  intervalSeconds: 30,
};

function claim() {
  return {
    id: randomUUID(),
    entryId: randomUUID(),
    recipient: 'recipient@example.invalid',
    lease: randomUUID(),
    leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    attempt: 1,
    timezone: 'Asia/Kuala_Lumpur',
    dueDate: '2026-12-15',
    daysBefore: 1,
  };
}

function approvalClaim() {
  return {
    id: randomUUID(),
    requestId: randomUUID(),
    recipient: 'checker@example.invalid',
    lease: randomUUID(),
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    attempt: 1,
  };
}

describe('Calendar reminder recovery', () => {
  let worker: CalendarReminderWorker;
  let health: CalendarHealth;
  let claims: ReturnType<typeof claim>[];
  const approvals: ReturnType<typeof approvalClaim>[] = [];
  const approvalFinishes: unknown[] = [];
  let sessionAvailable: boolean;
  let acknowledged: boolean;
  const finishes: unknown[] = [];
  const http = vi.fn(async (url: string, options: RequestInit) => {
    if (!url.startsWith(origin + '/')) throw new Error('Unexpected request');
    if (url.includes('/auth/v1/token')) {
      if (!sessionAvailable) throw new Error('No session');
      return Response.json({ access_token: randomUUID(), expires_in: 3600 });
    }
    if (url === approvalPath + 'claim') return Response.json(approvals.shift() ?? null);
    if (url === calendarPath + 'claim') return Response.json(claims.shift() ?? null);
    if (url === approvalPath + 'finish' || url === calendarPath + 'finish') {
      if (typeof options.body !== 'string') throw new Error('Expected an encoded request body');
      if (url === approvalPath + 'finish') {
        approvalFinishes.push(JSON.parse(options.body));
        return Response.json({ updated: true });
      }
      finishes.push(JSON.parse(options.body));
      return Response.json({ updated: acknowledged });
    }
    throw new Error('Unexpected endpoint');
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T01:00:00Z')); // 9 AM MYT
    vi.stubEnv('ERP_CALENDAR_RELAY', JSON.stringify(relay));
    vi.stubEnv('ERP_CALENDAR_WEB_ORIGIN', origin);
    vi.stubEnv('ERP_CALENDAR_WORKER_TOKEN', randomUUID());
    vi.stubEnv('ERP_CALENDAR_CAPTURE_DIRECTORY', 'mock-capture');
    vi.stubGlobal('fetch', http);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    health = new CalendarHealth();
    worker = new CalendarReminderWorker({ WORKER_MODE: 'active', NODE_ENV: 'test' }, health);
    claims = [];
    approvals.length = 0;
    approvalFinishes.length = 0;
    sessionAvailable = true;
    finishes.length = 0;
    acknowledged = true;
  });

  afterEach(() => {
    worker.onModuleDestroy();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('reports missed polls and recovers after a successful empty check', async () => {
    sessionAvailable = false;
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(health.summary()).toMatchObject({ status: 'unavailable', consecutiveFailures: 1 });
    sessionAvailable = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(health.summary()).toMatchObject({ status: 'ready', consecutiveFailures: 0 });
    expect(JSON.stringify(health.summary())).not.toContain(relay.email);
    worker.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(91_000);
    expect(health.summary().status).toBe('stale');
  });

  it('acknowledges payment and calendar leases separately during the same poll', async () => {
    const payment = approvalClaim();
    const reminder = claim();
    approvals.push(payment);
    claims.push(reminder);
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(approvalFinishes).toEqual([
      { id: payment.id, lease: payment.lease, outcome: 'captured' },
    ]);
    expect(finishes).toEqual([{ id: reminder.id, lease: reminder.lease, outcome: 'captured' }]);
    expect(files.writeFile).toHaveBeenCalledTimes(2);
    expect(files.writeFile.mock.calls[0]?.[1]).toContain('/approvals/' + payment.requestId);
    expect(files.writeFile.mock.calls[1]?.[1]).toContain('/calendar?entry=' + reminder.entryId);
    expect(health.summary().totals.captured).toBe(1);
  });

  it('continues calendar delivery when the approval mailbox cannot sign in', async () => {
    http.mockRejectedValueOnce(new Error('No approval session'));
    const item = claim();
    claims.push(item);
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(finishes).toEqual([{ id: item.id, lease: item.lease, outcome: 'captured' }]);
    expect(approvalFinishes).toHaveLength(0);
    expect(health.summary().status).toBe('ready');
  });

  it('never reports a capture as confirmed when the API rejected its lease', async () => {
    const item = claim();
    claims.push(item);
    acknowledged = false;
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(health.summary()).toMatchObject({ status: 'unavailable', totals: { captured: 0 } });
    expect(finishes).toEqual([{ id: item.id, lease: item.lease, outcome: 'captured' }]);
    // File already exists after an ambiguous acknowledgement. The new lease reuses its target.
    files.link.mockRejectedValueOnce(Object.assign(new Error('Exists'), { code: 'EEXIST' }));
    claims.push({ ...item, lease: randomUUID(), attempt: 2 });
    acknowledged = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(files.link.mock.calls[1]?.[1]).toBe(files.link.mock.calls[0]?.[1]);
    expect(health.summary()).toMatchObject({ status: 'ready', totals: { captured: 1 } });
  });

  it('holds a recovered backlog to twenty deliveries per batch', async () => {
    claims = Array.from({ length: 21 }, claim);
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(finishes).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finishes).toHaveLength(21);
    expect(health.summary()).toMatchObject({ mode: 'capture', totals: { captured: 21 } });
    expect(http.mock.calls.every(([url]) => url.startsWith(origin + '/'))).toBe(true);
  });

  it.each([
    ['Asia/Kuala_Lumpur', '2026-12-14T00:59:55Z'],
    ['Asia/Dhaka', '2026-12-14T02:59:55Z'],
  ])(
    'wakes at 9 AM in %s instead of waiting for the next regular poll',
    async (timezone, before) => {
      vi.setSystemTime(new Date(before));
      worker.onModuleInit();
      await vi.advanceTimersByTimeAsync(0);
      claims.push({ ...claim(), timezone });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(finishes).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(finishes).toHaveLength(1);
    },
  );

  it('distinguishes broken delivery from a responsive polling API', () => {
    health.start('capture', 30);
    health.success('retry');
    health.success('retry');
    health.success('failed');
    health.success();
    expect(health.summary()).toMatchObject({
      status: 'unavailable',
      consecutiveDeliveryFailures: 3,
    });
    health.success('captured');
    expect(health.summary()).toMatchObject({ status: 'ready', consecutiveDeliveryFailures: 0 });
  });

  it.each([
    ['Asia/Kuala_Lumpur', '2026-12-14T16:00:00Z'],
    ['Asia/Dhaka', '2026-12-14T18:00:00Z'],
  ])('does not deliver a claim at midnight in %s on its due date', async (timezone, midnight) => {
    vi.setSystemTime(new Date(midnight));
    claims.push({ ...claim(), timezone });
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(files.writeFile).not.toHaveBeenCalled();
    expect(finishes).toHaveLength(0);
    expect(health.summary().status).toBe('unavailable');
  });

  it('keeps a Dhaka reminder open at Malaysia midnight and labels both message formats', async () => {
    vi.setSystemTime(new Date('2026-12-14T16:00:00Z'));
    const item = { ...claim(), timezone: 'Asia/Dhaka' };
    claims.push(item);
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    const message = files.writeFile.mock.calls[0]?.[1];
    expect(message).toContain('Due Tuesday, 15 December 2026 (Bangladesh time).');
    expect(message).toContain('&middot; Bangladesh time');
    expect(message).not.toContain('Malaysia time');
    expect(finishes).toEqual([{ id: item.id, lease: item.lease, outcome: 'captured' }]);
  });

  it('does not assume a fallback time zone for an invalid company claim', async () => {
    claims.push({ ...claim(), timezone: 'Invalid/TimeZone' });
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(files.writeFile).not.toHaveBeenCalled();
    expect(finishes).toHaveLength(0);
    expect(health.summary().status).toBe('unavailable');
  });

  it('delivers a seven-day reminder to its claimed assignee and includes the item link', async () => {
    const item = { ...claim(), dueDate: '2026-12-21', daysBefore: 7 };
    claims.push(item);
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(files.writeFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('To: ' + item.recipient + '\r\n'),
      expect.any(Object),
    );
    expect(files.writeFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('7 days before the due date'),
      expect.any(Object),
    );
    expect(files.writeFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('/calendar?entry=' + item.entryId),
      expect.any(Object),
    );
    expect(files.writeFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('Content-Type: multipart/alternative'),
      expect.any(Object),
    );
    expect(files.writeFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('Monday, 21 December 2026 (Malaysia time)'),
      expect.any(Object),
    );
    expect(finishes).toEqual([{ id: item.id, lease: item.lease, outcome: 'captured' }]);
  });

  it('expires a three-day reminder at the end of its scheduled day', async () => {
    vi.setSystemTime(new Date('2026-12-14T16:00:00Z')); // Midnight MYT, two days before due
    claims.push({ ...claim(), dueDate: '2026-12-17', daysBefore: 3 });
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(files.writeFile).not.toHaveBeenCalled();
    expect(finishes).toHaveLength(0);
    expect(health.summary().status).toBe('unavailable');
  });

  it('does not deliver an expired lease even when the reminder window is still open', async () => {
    claims.push({ ...claim(), leaseUntil: new Date().toISOString() });
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(files.writeFile).not.toHaveBeenCalled();
    expect(finishes).toHaveLength(0);
  });

  it('tracks a terminal capture failure and leaves retry timing to the database', async () => {
    files.writeFile.mockRejectedValueOnce(new Error('Unavailable'));
    claims.push({ ...claim(), attempt: 5 });
    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(finishes).toEqual([expect.objectContaining({ outcome: 'retry' })]);
    expect(health.summary().totals).toMatchObject({ failed: 1, captured: 0 });
  });

  it('distinguishes an unconfigured worker from an incomplete relay', () => {
    expect(health.summary().status).toBe('disabled');
    vi.stubEnv('ERP_CALENDAR_RELAY', undefined);
    worker.onModuleInit();
    expect(health.summary().status).toBe('incomplete');
    expect(http).not.toHaveBeenCalled();
  });

  it('uses Resend for the configured localhost mailbox and captures other claims', async () => {
    const assignee = 'administrator@workspace.example.invalid';
    const authorized = { ...claim(), recipient: assignee };
    const other = claim();
    claims.push(authorized, other);
    vi.stubEnv('ERP_CALENDAR_LOCAL_ASSIGNEE', assignee);
    vi.stubEnv('ERP_CALENDAR_LOCAL_RECIPIENT', 'owner@example.com');
    vi.stubEnv('ERP_CALENDAR_EMAIL_FROM', 'calendar@example.com');
    vi.stubEnv('ERP_CALENDAR_EMAIL_API_KEY', 're_fixture-only');
    const providerRequests: RequestInit[] = [];
    vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
      if (url === 'https://api.resend.com/emails') {
        providerRequests.push(options);
        return Promise.resolve(Response.json({ id: 'accepted-fixture' }));
      }
      return http(url, options);
    });

    worker.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);

    expect(providerRequests).toEqual([
      expect.objectContaining({
        headers: expect.objectContaining({
          'idempotency-key': 'calendar-reminder/' + authorized.id,
        }),
        body: expect.stringContaining('"to":["owner@example.com"]'),
      }),
    ]);
    const body = providerRequests[0]?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON email payload');
    expect(JSON.parse(body)).toMatchObject({
      subject: 'Seri Mechan calendar reminder',
      html: expect.stringContaining('Open Calendar item'),
      text: expect.stringContaining('Tuesday, 15 December 2026'),
    });
    expect(finishes).toEqual([
      {
        id: authorized.id,
        lease: authorized.lease,
        outcome: 'sent',
        providerId: 'accepted-fixture',
      },
      { id: other.id, lease: other.lease, outcome: 'captured' },
    ]);
    expect(files.writeFile).toHaveBeenCalledTimes(1);
  });

  it('rejects a localhost override that points to a synthetic inbox', () => {
    vi.stubEnv('ERP_CALENDAR_LOCAL_ASSIGNEE', 'administrator@workspace.example.invalid');
    vi.stubEnv('ERP_CALENDAR_LOCAL_RECIPIENT', 'owner@example.invalid');
    vi.stubEnv('ERP_CALENDAR_EMAIL_FROM', 'calendar@example.com');
    vi.stubEnv('ERP_CALENDAR_EMAIL_API_KEY', 're_fixture-only');
    expect(() => {
      worker.onModuleInit();
    }).toThrow(/localhost Calendar mailbox/);
    expect(http).not.toHaveBeenCalled();
  });

  it('forbids external relay origins in local development and test', () => {
    const external = 'https://example.invalid';
    vi.stubEnv(
      'ERP_CALENDAR_RELAY',
      JSON.stringify({ ...relay, apiOrigin: external, authOrigin: external }),
    );
    vi.stubEnv('ERP_CALENDAR_WEB_ORIGIN', external);
    vi.stubEnv('ERP_CALENDAR_EMAIL_API_KEY', randomUUID());
    vi.stubEnv('ERP_CALENDAR_EMAIL_FROM', 'test@example.invalid');
    expect(() => {
      worker.onModuleInit();
    }).toThrow(/calendar capture/);
    expect(http).not.toHaveBeenCalled();
  });
});
