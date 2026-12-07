import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AppEnvConfig } from '@erp/config';
import {
  exceptionScanRelaySchema,
  exceptionScanRelaySessionSchema,
  exceptionScanResultSchema,
} from '@erp/contracts';
import { WORKER_ENV_TOKEN } from './worker-runtime.service';

type Relay = ReturnType<typeof exceptionScanRelaySchema.parse>;

@Injectable()
export class ExceptionScanWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExceptionScanWorkerService.name);
  private readonly stop = new AbortController();
  private timer?: NodeJS.Timeout;
  private session?: { token: string; renewAt: number };
  private failed = false;

  constructor(
    @Inject(WORKER_ENV_TOKEN) private readonly env: Pick<AppEnvConfig, 'WORKER_MODE' | 'NODE_ENV'>,
  ) {}

  onModuleInit() {
    const raw = process.env.ERP_EXCEPTION_SCAN_RELAY;
    if (this.env.WORKER_MODE !== 'active' || !raw) return;
    let relay: Relay;
    try {
      relay = exceptionScanRelaySchema.parse(JSON.parse(raw));
      if (
        this.env.NODE_ENV !== 'test' &&
        [relay.apiOrigin, relay.authOrigin].some((origin) => !origin.startsWith('https://'))
      ) {
        throw new Error('HTTPS required');
      }
    } catch {
      throw new Error('Invalid exception scan relay configuration');
    }
    void this.scan(relay);
  }

  onModuleDestroy() {
    this.stop.abort();
    if (this.timer) clearTimeout(this.timer);
  }

  private async token(relay: Relay) {
    if (this.session && this.session.renewAt > Date.now()) return this.session.token;
    const response = await fetch(relay.authOrigin + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(4000)]),
      headers: { apikey: relay.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email: relay.email, password: relay.password }),
    });
    if (!response.ok) throw new Error('Exception relay authentication unavailable');
    const session = exceptionScanRelaySessionSchema.parse(await response.json());
    this.session = {
      token: session.access_token,
      renewAt: Date.now() + (session.expires_in - 20) * 1000,
    };
    return this.session.token;
  }

  private isStopped(): boolean {
    return this.stop.signal.aborted;
  }

  private async scan(relay: Relay) {
    if (this.isStopped()) return;
    const interval = relay.intervalSeconds * 1000;
    let delay = interval;
    try {
      const token = await this.token(relay);
      const response = await fetch(relay.apiOrigin + '/api/v1/operations/exceptions/scan', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(22000)]),
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          'x-tenant-id': relay.tenantId,
          'x-company-id': relay.companyId,
        },
        body: '{}',
      });
      if (response.status === 401) this.session = undefined;
      if (!response.ok) throw new Error('Exception scan unavailable');
      const result = exceptionScanResultSchema.parse(await response.json());
      if (result.state === 'failed') throw new Error('Exception observation unavailable');
      if (result.more) delay = 5000;
      if (result.state === 'busy') return;
      if (result.state === 'partial' && !this.failed && !this.isStopped()) {
        this.logger.warn('Scheduled exception scanning encountered an unavailable source');
      }
      this.failed = result.state === 'partial';
    } catch {
      if (!this.failed && !this.isStopped()) {
        this.logger.warn('Scheduled exception scanning could not complete');
      }
      this.failed = true;
      delay = Math.min(900000, interval * 2);
    } finally {
      if (!this.isStopped()) {
        this.timer = setTimeout(() => {
          void this.scan(relay);
        }, delay).unref();
      }
    }
  }
}
