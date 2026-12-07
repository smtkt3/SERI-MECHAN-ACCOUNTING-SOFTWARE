import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AppEnvConfig } from '@erp/config';
import { sabreEnsRelaySchema } from '@erp/contracts';
import { WORKER_ENV_TOKEN } from './worker-runtime.service';

type Relay = ReturnType<typeof sabreEnsRelaySchema.parse>;

@Injectable()
export class SabreEnsWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SabreEnsWorkerService.name);
  private readonly shutdown = new AbortController();
  private config?: Relay;
  private timer?: NodeJS.Timeout;
  private bearer?: { value: string; until: number };
  private failed = false;

  constructor(@Inject(WORKER_ENV_TOKEN) private readonly env: AppEnvConfig) {}

  onModuleInit() {
    const raw = process.env.SABRE_ENS_RELAY;
    if (this.env.WORKER_MODE !== 'active' || !raw) return;
    try {
      const settings = sabreEnsRelaySchema.parse(JSON.parse(raw));
      if (
        this.env.NODE_ENV !== 'test' &&
        [settings.authOrigin, settings.apiOrigin].some((origin) => !origin.startsWith('https://'))
      )
        throw new Error('HTTPS required');
      this.config = settings;
    } catch {
      throw new Error('Invalid Sabre ENS worker relay configuration');
    }
    void this.tick();
  }

  onModuleDestroy() {
    this.shutdown.abort();
    if (this.timer) clearTimeout(this.timer);
  }

  private async authenticate(config: Relay) {
    if (this.bearer && this.bearer.until > Date.now()) return this.bearer.value;
    const response = await fetch(config.authOrigin + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(4000)]),
      headers: { apikey: config.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email: config.email, password: config.password }),
    });
    if (!response.ok) throw new Error('Relay authentication failed');
    const token = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (
      typeof token.access_token !== 'string' ||
      typeof token.expires_in !== 'number' ||
      token.expires_in <= 0
    )
      throw new Error('Invalid relay session');
    this.bearer = { value: token.access_token, until: Date.now() + (token.expires_in - 20) * 1000 };
    return this.bearer.value;
  }

  // Shutdown can begin while authentication or delivery is awaited.
  private isStopping(): boolean {
    return this.shutdown.signal.aborted;
  }

  async tick() {
    const config = this.config;
    if (!config || this.isStopping()) return;
    let delay = 2500;
    try {
      const auth = await this.authenticate(config);
      const result = await fetch(config.apiOrigin + '/api/v1/travel/ticketing/sabre/ens/process', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(22000)]),
        headers: {
          authorization: 'Bearer ' + auth,
          'x-tenant-id': config.tenantId,
          'x-company-id': config.companyId,
        },
      });
      if (result.status === 401) this.bearer = undefined;
      if (!result.ok) throw new Error('ENS processing unavailable');
      const response = (await result.json()) as { processed?: unknown };
      if (typeof response.processed !== 'boolean')
        throw new Error('Unexpected ENS worker response');
      if (response.processed) delay = 250;
      this.failed = false;
    } catch {
      if (!this.failed && !this.isStopping())
        this.logger.warn('Sabre ENS processing is temporarily unavailable');
      this.failed = true;
      delay = 10000;
    } finally {
      if (!this.isStopping())
        this.timer = setTimeout(() => {
          void this.tick();
        }, delay).unref();
    }
  }
}
