import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  isOwnedBspFixture,
  bspFeedConfig,
  sabreEnsRelaySchema,
  type BspFeed,
  type BspClaim,
} from '@erp/contracts';
import type { AppEnvConfig } from '@erp/config';
import { WORKER_ENV_TOKEN } from './worker-runtime.service';
import { classifyBsp } from './bsp-parser';
import { receiveBsp, approvedBspEndpoint, type ApprovedDestination } from './bsp-sftp';
type Relay = ReturnType<typeof sabreEnsRelaySchema.parse>;
interface Work {
  attempt: string;
  digest: string;
  bytes: string;
  config: BspFeed;
  complete: boolean;
}
@Injectable()
export class BspWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(BspWorkerService.name);
  private readonly shutdown = new AbortController();
  private config?: Relay;
  private timer?: NodeJS.Timeout;
  private token?: { value: string; until: number };
  private busy = false;
  constructor(@Inject(WORKER_ENV_TOKEN) private readonly env: AppEnvConfig) {}
  onModuleInit() {
    if (this.env.WORKER_MODE !== 'active' || !process.env.BSP_RELAY) return;
    const config = sabreEnsRelaySchema.parse(JSON.parse(process.env.BSP_RELAY));
    if (
      [config.authOrigin, config.apiOrigin].some(
        (origin) =>
          !origin.startsWith('https://') &&
          !(
            this.env.NODE_ENV === 'test' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname)
          ),
      )
    )
      throw new Error('Secure BSP relay origins required');
    this.config = config;
    void this.tick();
  }
  onModuleDestroy() {
    this.shutdown.abort();
    clearTimeout(this.timer);
  }
  private async request<T>(path: string, body?: unknown): Promise<T> {
    const c = this.config;
    if (!c) throw new Error('Missing relay binding');
    const signal = () => AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(10000)]);
    if (!this.token || this.token.until <= Date.now()) {
      const response = await fetch(c.authOrigin + '/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: { apikey: c.publishableKey, 'content-type': 'application/json' },
        body: JSON.stringify({ email: c.email, password: c.password }),
        signal: signal(),
        redirect: 'error',
      });
      if (!response.ok) throw new Error('Session unavailable');
      const t = (await response.json()) as { access_token: string; expires_in: number };
      if (typeof t.access_token !== 'string' || !(t.expires_in > 0))
        throw new Error('Session unavailable');
      this.token = { value: t.access_token, until: Date.now() + (t.expires_in - 20) * 1000 };
    }
    const response = await fetch(c.apiOrigin + '/api/v1/integrations/bsp/worker/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + this.token.value,
        'x-company-id': c.companyId,
        'x-tenant-id': c.tenantId,
        'content-type': 'application/json',
      },
      signal: signal(),
      redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 401) this.token = undefined;
    if (!response.ok) throw new Error('BSP evidence service unavailable');
    const result = await response.text();
    return result ? (JSON.parse(result) as T) : (null as T);
  }
  private stopping() {
    return this.shutdown.signal.aborted;
  }
  private async receive(claim: BspClaim) {
    if (!this.config) return;
    const f = bspFeedConfig.parse(claim.config);
    const fence = { version: claim.version, leaseId: claim.leaseId };
    const cancelled = new AbortController();
    const signal = AbortSignal.any([this.shutdown.signal, cancelled.signal]);
    let renewing = false;
    const heartbeat = setInterval(() => {
      if (renewing || signal.aborted) return;
      renewing = true;
      void this.request('renew', fence)
        .catch(() => {
          cancelled.abort();
        })
        .finally(() => {
          renewing = false;
        });
    }, 8000).unref();
    try {
      let binding: ApprovedDestination & { tenantId: string; companyId: string };
      let credentials: {
        username: string;
        privateKey?: string;
        passphrase?: string;
        password?: string;
      };
      try {
        const candidate = JSON.parse(process.env.BSP_DESTINATION ?? '{}') as typeof binding | null;
        if (
          candidate?.tenantId !== this.config.tenantId ||
          candidate.companyId !== this.config.companyId ||
          !approvedBspEndpoint(f, candidate)
        )
          throw Error('Unbound destination');
        binding = candidate;
        const secret = JSON.parse(process.env[f.secretRef] ?? '{}') as Record<string, unknown>;
        if (typeof secret.username !== 'string' || !secret.username) throw Error('Missing user');
        if (
          f.authMode === 'private-key' &&
          typeof secret.privateKey === 'string' &&
          secret.privateKey
        ) {
          credentials = {
            username: secret.username,
            privateKey: secret.privateKey,
            passphrase: typeof secret.passphrase === 'string' ? secret.passphrase : undefined,
          };
        } else if (
          f.authMode === 'password' &&
          typeof secret.password === 'string' &&
          secret.password
        ) {
          credentials = { username: secret.username, password: secret.password };
        } else throw Error('Missing credentials');
      } catch {
        await this.request('attempt', { ...fence, outcome: 'config-invalid' });
        return;
      }
      const terminal = { observed: false };
      const poll = await receiveBsp(
        f,
        binding,
        credentials,
        async (outcome, name) => {
          if (signal.aborted || terminal.observed) return;
          await this.request('attempt', { ...fence, outcome, name });
          terminal.observed = [
            'interrupted',
            'host-key-failed',
            'auth-failed',
            'config-invalid',
          ].includes(outcome);
        },
        async (file) => {
          if (signal.aborted || terminal.observed) throw Error('Receiver lease ended');
          await this.request('delivery', { ...fence, ...file });
        },
        claim.cursor,
        signal,
      );
      if (!signal.aborted && !terminal.observed && poll.session !== 'cancelled') {
        await this.request('end-poll', {
          ...fence,
          cursor: poll.cursor,
          healthy: poll.session === 'healthy',
        });
      }
    } finally {
      clearInterval(heartbeat);
    }
  }
  async tick() {
    if (!this.config || this.busy || this.shutdown.signal.aborted) return;
    clearTimeout(this.timer);
    this.busy = true;
    try {
      const claim = await this.request<BspClaim | null>('claim', {});
      if (claim) await this.receive(claim);
      for (let i = 0; i < 8; i++) {
        const item = await this.request<Work | null>('work');
        if (!item) break;
        const synthetic =
          isOwnedBspFixture(item.config) &&
          ['development', 'test'].includes(this.env.NODE_ENV) &&
          process.env.BSP_SYNTHETIC_COMPANY === this.config.companyId;
        const result = classifyBsp(
          Buffer.from(item.bytes, 'base64'),
          item.config,
          synthetic,
          item.complete,
        );
        await this.request('finish', { attempt: item.attempt, digest: item.digest, result });
      }
    } catch {
      if (!this.stopping()) this.log.warn('BSP worker could not complete this cycle');
    } finally {
      this.busy = false;
      if (!this.stopping()) this.timer = setTimeout(() => void this.tick(), 5000).unref();
    }
  }
}
