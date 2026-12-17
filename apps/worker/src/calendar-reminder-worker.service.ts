import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { link, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  calendarClaimSchema,
  exceptionScanRelaySchema,
  exceptionScanRelaySessionSchema,
  paymentApprovalMailClaimSchema,
  type CalendarClaim,
  type CalendarFinish,
} from '@erp/contracts';
import type { AppEnvConfig } from '@erp/config';
import { CalendarHealth } from './calendar-health';
import { captureCalendarEmail, renderCalendarReminder } from './calendar-reminder-email';
import { WORKER_ENV_TOKEN } from './worker-runtime.service';

type Relay = ReturnType<typeof exceptionScanRelaySchema.parse>;
interface ResendSender {
  mode: 'resend';
  from: string;
  apiKey: string;
}
interface LocalMailbox extends ResendSender {
  assignee: string;
  recipient: string;
}
type Sender = { mode: 'capture'; folder: string; mailbox?: LocalMailbox } | ResendSender;
type Delivery = Pick<CalendarFinish, 'outcome' | 'providerId'>;
const batchSize = 20;
// Empty polls have no claim or time zone. Wake at both 09:00 openings
// (01:00 UTC in Malaysia, 03:00 UTC in Bangladesh). PostgreSQL grants the lease.
function nextOpening(started: number) {
  return [1, 3]
    .map((hour) => new Date(started).setUTCHours(hour, 0, 0, 0))
    .find((time) => time > started);
}

// PostgreSQL owns the start of the window. Recheck its end after network delays or sleep.
function expired(claim: CalendarClaim) {
  const now = Date.now();
  const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: claim.timezone }).format(now);
  const day = Date.parse(localDay + 'T00:00:00Z');
  const dueDay = Date.parse(claim.dueDate + 'T00:00:00Z');
  const dayAfterReminder = dueDay - (claim.daysBefore - 1) * 86_400_000;
  return (
    day >= dayAfterReminder ||
    (claim.leaseUntil !== undefined && Date.parse(claim.leaseUntil) <= now)
  );
}
function isLoopback(origin: string) {
  return /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin);
}
// A synthetic localhost may deliver only to an explicitly configured mailbox.
function localMailbox(
  from: string | undefined,
  apiKey: string | undefined,
): LocalMailbox | undefined {
  const assignee = process.env.ERP_CALENDAR_LOCAL_ASSIGNEE;
  const recipient = process.env.ERP_CALENDAR_LOCAL_RECIPIENT;
  if (!assignee && !recipient) return;
  const address = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
  if (
    !assignee ||
    !address.test(assignee) ||
    !assignee.toLowerCase().endsWith('@workspace.example.invalid') ||
    !recipient ||
    !address.test(recipient) ||
    /\.(?:test|example|invalid|localhost)$/i.test(recipient) ||
    !from ||
    !address.test(from) ||
    !apiKey?.startsWith('re_')
  )
    throw new Error('The localhost Calendar mailbox configuration is incomplete or invalid.');
  return { mode: 'resend', from, apiKey, assignee: assignee.toLowerCase(), recipient };
}

function fileExists(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST';
}

@Injectable()
export class CalendarReminderWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CalendarReminderWorker.name);
  private readonly stop = new AbortController();
  private timer?: NodeJS.Timeout;
  private session?: { token: string; renewAt: number };

  constructor(
    @Inject(WORKER_ENV_TOKEN) private readonly env: Pick<AppEnvConfig, 'WORKER_MODE' | 'NODE_ENV'>,
    @Inject(CalendarHealth) private readonly health: CalendarHealth = new CalendarHealth(),
  ) {}

  onModuleInit() {
    if (this.env.WORKER_MODE !== 'active') return;
    if (!process.env.ERP_CALENDAR_RELAY) {
      if (
        process.env.ERP_CALENDAR_CAPTURE_DIRECTORY ||
        process.env.ERP_CALENDAR_EMAIL_API_KEY ||
        process.env.ERP_CALENDAR_EMAIL_FROM ||
        process.env.ERP_CALENDAR_WORKER_TOKEN
      ) {
        this.health.incomplete();
        this.logger.warn('Calendar relay configuration is incomplete');
      }
      return;
    }
    const relay = exceptionScanRelaySchema.parse(JSON.parse(process.env.ERP_CALENDAR_RELAY));
    const secret = process.env.ERP_CALENDAR_WORKER_TOKEN;
    const web = process.env.ERP_CALENDAR_WEB_ORIGIN;
    if (!secret || secret.length < 32 || !web || new URL(web).origin !== web)
      throw new Error('Calendar worker configuration is incomplete');
    const addresses = [relay.apiOrigin, relay.authOrigin, web];
    const local = ['development', 'test'].includes(this.env.NODE_ENV);
    const apiKey = process.env.ERP_CALENDAR_EMAIL_API_KEY;
    const from = process.env.ERP_CALENDAR_EMAIL_FROM;
    const folder = process.env.ERP_CALENDAR_CAPTURE_DIRECTORY;
    let sender: Sender;
    if (local && folder && addresses.every(isLoopback)) {
      const mailbox = localMailbox(from, apiKey);
      sender = { mode: 'capture', folder, mailbox };
    } else if (
      !local &&
      apiKey &&
      from &&
      addresses.every((origin) => origin.startsWith('https://'))
    )
      sender = { mode: 'resend', from, apiKey };
    else
      throw new Error('Configure local calendar capture or an authenticated HTTPS email sender.');
    this.health.start(sender.mode, relay.intervalSeconds);
    void this.tick(relay, web, secret, sender);
  }

  onModuleDestroy() {
    this.stop.abort();
    clearTimeout(this.timer);
  }

  private stopped() {
    return this.stop.signal.aborted;
  }

  private signal() {
    return AbortSignal.any([this.stop.signal, AbortSignal.timeout(8000)]);
  }

  private async token(relay: Relay) {
    if (this.session && this.session.renewAt > Date.now()) return this.session.token;
    const resp = await fetch(relay.authOrigin + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      redirect: 'error',
      signal: this.signal(),
      headers: { apikey: relay.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email: relay.email, password: relay.password }),
    });
    if (!resp.ok) throw new Error('Calendar worker session unavailable');
    const session = exceptionScanRelaySessionSchema.parse(await resp.json());
    this.session = {
      token: session.access_token,
      renewAt: Date.now() + (session.expires_in - 20) * 1000,
    };
    return this.session.token;
  }

  private async request(
    relay: Relay,
    secret: string,
    action: 'claim' | 'finish',
    body: object = {},
    approvalCapture = false,
  ) {
    const auth = await this.token(relay);
    if (approvalCapture && !isLoopback(relay.apiOrigin))
      throw new Error('Local approval mailbox requires a loopback API');
    const path = approvalCapture
      ? '/api/v1/accounting/payment-approvals/worker/'
      : '/api/v1/operations/calendar/worker/';
    const response = await fetch(relay.apiOrigin + path + action, {
      method: 'POST',
      redirect: 'error',
      signal: this.signal(),
      headers: {
        authorization: 'Bearer ' + auth,
        'content-type': 'application/json',
        'x-tenant-id': relay.tenantId,
        'x-company-id': relay.companyId,
        'x-calendar-worker-token': secret,
      },
      body: JSON.stringify(body),
    });
    if (response.status === 401) this.session = undefined;
    if (!response.ok) throw new Error('Calendar reminder API unavailable');
    return response.json();
  }

  private async deliver(
    claim: CalendarClaim,
    relay: Relay,
    web: string,
    sender: Sender,
  ): Promise<Delivery> {
    const linkUrl =
      web +
      '/workspace/' +
      relay.tenantId +
      '/' +
      relay.companyId +
      '/calendar?entry=' +
      claim.entryId;
    try {
      const message = renderCalendarReminder(claim, linkUrl);
      const destination =
        sender.mode === 'resend'
          ? { from: sender.from, apiKey: sender.apiKey, recipient: claim.recipient }
          : sender.mailbox?.assignee === claim.recipient.toLowerCase()
            ? sender.mailbox
            : undefined;
      if (sender.mode === 'capture' && destination === undefined) {
        await mkdir(sender.folder, { recursive: true, mode: 0o700 });
        const target = join(sender.folder, claim.id + '.eml');
        const temp = join(sender.folder, randomUUID() + '.tmp');
        try {
          await writeFile(temp, captureCalendarEmail(claim, message), { flag: 'wx', mode: 0o600 });
          if (this.stopped() || expired(claim)) return { outcome: 'retry' };
          await link(temp, target);
        } catch (error) {
          if (!fileExists(error)) throw error;
        } finally {
          await unlink(temp).catch(() => undefined);
        }
        return { outcome: 'captured' };
      }
      if (destination === undefined || this.stopped() || expired(claim))
        return { outcome: 'retry' };
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: this.signal(),
        headers: {
          authorization: 'Bearer ' + destination.apiKey,
          'content-type': 'application/json',
          'idempotency-key': 'calendar-reminder/' + claim.id,
        },
        body: JSON.stringify({ from: destination.from, to: [destination.recipient], ...message }),
      });
      if (!response.ok) {
        return {
          outcome:
            response.status >= 500 || [408, 409, 429].includes(response.status)
              ? 'retry'
              : 'failed',
        };
      }
      const accept: unknown = await response.json();
      if (
        typeof accept === 'object' &&
        accept !== null &&
        'id' in accept &&
        typeof accept.id === 'string'
      )
        return { outcome: 'sent', providerId: accept.id.slice(0, 180) };
      return { outcome: 'retry' };
    } catch {
      return { outcome: 'retry' };
    }
  }

  private async captureApprovals(relay: Relay, web: string, secret: string, folder: string) {
    if (!isLoopback(relay.apiOrigin) || !isLoopback(web)) return;
    for (let count = 0; count < batchSize && !this.stopped(); count++) {
      const claim = paymentApprovalMailClaimSchema.parse(
        await this.request(relay, secret, 'claim', {}, true),
      );
      if (!claim || this.stopped()) return;
      const linkUrl =
        web +
        '/workspace/' +
        relay.tenantId +
        '/' +
        relay.companyId +
        '/approvals/' +
        claim.requestId;
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const target = join(folder, claim.id + '.eml');
      const temporary = join(folder, randomUUID() + '.tmp');
      const message =
        'To: ' +
        claim.recipient +
        '\r\nSubject: Payment approval requested\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n\r\nSign in to review the payment approval request.\r\n\r\n' +
        linkUrl;
      let outcome: 'captured' | 'failed' = 'captured';
      if (!claim.recipient.endsWith('.invalid') && !claim.recipient.endsWith('.test'))
        outcome = 'failed';
      else {
        try {
          await writeFile(temporary, message, { flag: 'wx', mode: 0o600 });
          if (this.stopped() || Date.parse(claim.leaseExpiresAt) <= Date.now()) return;
          await link(temporary, target);
        } catch (error) {
          if (!fileExists(error)) outcome = 'failed';
        } finally {
          await unlink(temporary).catch(() => undefined);
        }
      }
      const result: unknown = await this.request(
        relay,
        secret,
        'finish',
        { id: claim.id, lease: claim.lease, outcome },
        true,
      );
      if (
        !result ||
        typeof result !== 'object' ||
        !('updated' in result) ||
        result.updated !== true
      ) {
        throw new Error('Payment approval mailbox did not acknowledge the lease');
      }
    }
  }

  private async tick(relay: Relay, web: string, secret: string, sender: Sender) {
    if (this.stopped()) return;
    const started = Date.now();
    const opening = nextOpening(started);
    let delay = relay.intervalSeconds * 1000;
    try {
      if (sender.mode === 'capture') {
        await this.captureApprovals(relay, web, secret, sender.folder).catch(() => {
          if (!this.stopped()) this.logger.warn('Local payment approval mailbox did not complete');
        });
      }
      for (let count = 0; count < batchSize && !this.stopped(); count++) {
        const claim = calendarClaimSchema.parse(await this.request(relay, secret, 'claim'));
        if (this.stopped()) return;
        if (!claim) {
          this.health.success();
          break;
        }
        // Do not start work with an expired lease or after the reminder window.
        if (expired(claim)) throw new Error('Calendar reminder claim expired');
        const delivery = await this.deliver(claim, relay, web, sender);
        if (this.stopped()) return;
        const result: unknown = await this.request(relay, secret, 'finish', {
          id: claim.id,
          lease: claim.lease,
          ...delivery,
        });
        if (
          !result ||
          typeof result !== 'object' ||
          !('updated' in result) ||
          result.updated !== true
        )
          throw new Error('Calendar reminder acknowledgement was not confirmed');
        const outcome =
          delivery.outcome === 'retry' && claim.attempt === 5 ? 'failed' : delivery.outcome;
        this.health.success(outcome);
        if (outcome === 'failed') this.logger.warn('Calendar reminder delivery failed');
        // Recover a backlog in bounded batches. Each retry remains subject to DB backoff.
        if (count === batchSize - 1) delay = 1000;
      }
    } catch {
      if (!this.stopped()) {
        const failures = this.health.failure();
        if (failures === 1 || failures % 10 === 0)
          this.logger.warn('Calendar reminder cycle could not complete');
      }
    } finally {
      if (!this.stopped()) {
        if (opening !== undefined) delay = Math.min(delay, Math.max(1, opening - Date.now()));
        this.timer = setTimeout(() => {
          void this.tick(relay, web, secret, sender);
        }, delay).unref();
      }
    }
  }
}
