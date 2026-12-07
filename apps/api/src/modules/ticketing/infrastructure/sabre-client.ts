import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { parseSabreConnection, sabreEndpoints, type SabreConnection } from '@erp/config';
import type { SabreErrorCode } from '@erp/contracts';
import { z } from 'zod';
import { ApiConfigService } from '../../../config/api-config.service';
import type { SabreConfiguration, SabreProvider, SabreReadResult } from '../application/sabre.port';
import { normaliseBooking, object, providerCode, redactSabreResponse } from './sabre-booking';

const maxResponseBytes = 2 * 1024 * 1024;
const invalidTokenCodes = new Set(['INVALID_TOKEN', 'TOKEN_EXPIRED', 'ERR.2SG.SEC.INVALID_TOKEN']);
const missingBookingCodes = new Set([
  'PNR_NOT_FOUND',
  'BOOKING_NOT_FOUND',
  'ERR.RULES.PNR.NOT_FOUND',
]);
const forbiddenCodes = new Set(['ACCESS_DENIED', 'FORBIDDEN', 'UNAUTHORIZED_PCC']);
const authSchema = z.object({
  access_token: z
    .string()
    .min(1)
    .max(16_384)
    .regex(/^[\x21-\x7e]+$/),
  token_type: z.string().refine((value) => value.toLowerCase() === 'bearer'),
  expires_in: z
    .string()
    .regex(/^\d{1,8}$/)
    .transform(Number)
    .pipe(z.number().int().positive()),
});

class SabreRequestError extends Error {
  constructor(readonly code: SabreErrorCode) {
    super(code);
  }
}
interface Token {
  value: string;
  usableUntil: number;
}
const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64');

export function sabreRestTokenRequest(c: SabreConnection) {
  if (c.SABRE_REST_AUTH_MODE === 'OAUTH_V2_EPR') {
    const identity = ['V1', c.SABRE_EPR, c.SABRE_AUTH_PCC, c.SABRE_REST_DOMAIN].join(':');
    return {
      path: '/v2/auth/token',
      authorization: 'Basic ' + b64(b64(identity) + ':' + b64(c.SABRE_API_PASSWORD)),
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
    };
  }
  if (c.SABRE_REST_AUTH_MODE === 'OAUTH_V3_APPLICATION_EPR') {
    const clientId = c.SABRE_APPLICATION_CLIENT_ID;
    const clientSecret = c.SABRE_APPLICATION_CLIENT_SECRET;
    if (!clientId || !clientSecret) throw new SabreRequestError('SABRE_AUTH_FAILED');
    return {
      path: '/v3/auth/token',
      authorization: 'Basic ' + b64(clientId + ':' + clientSecret),
      body: new URLSearchParams({
        grant_type: 'password',
        username: c.SABRE_EPR + '-' + c.SABRE_AUTH_PCC + '-AA',
        password: c.SABRE_API_PASSWORD,
      }),
    };
  }
  throw new SabreRequestError('SABRE_UNAVAILABLE');
}

function failureCode(status: number, code: string | null): SabreErrorCode {
  if (status === 429) return 'SABRE_RATE_LIMITED';
  if (status === 401) return 'SABRE_AUTH_FAILED';
  if (status === 403 || (code && forbiddenCodes.has(code))) return 'SABRE_ACCESS_DENIED';
  if (status === 404 || (code && missingBookingCodes.has(code))) return 'SABRE_NOT_FOUND';
  return 'SABRE_UNAVAILABLE';
}

async function jsonBody(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new SabreRequestError('SABRE_RESPONSE_UNRECOGNISED');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const hash = createHash('sha256');
  let bytes = 0;
  let raw = '';
  try {
    for (;;) {
      const block = await reader.read();
      if (block.done) break;
      const chunk: unknown = block.value;
      if (!(chunk instanceof Uint8Array))
        throw new SabreRequestError('SABRE_RESPONSE_UNRECOGNISED');
      bytes += chunk.byteLength;
      if (bytes > maxResponseBytes) throw new SabreRequestError('SABRE_RESPONSE_UNRECOGNISED');
      hash.update(chunk);
      raw += decoder.decode(chunk, { stream: true });
    }
    raw += decoder.decode();
    // Preserve original JSON numeric lexemes, including money with trailing zeroes.
    const body: unknown = JSON.parse(
      raw,
      (_key: string, value: unknown, context?: { source?: string }): unknown =>
        typeof value === 'number' ? (context?.source ?? null) : value,
    );
    return { body: object(body), digest: hash.digest('hex') };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name)) {
      throw new SabreRequestError('SABRE_TIMEOUT');
    }
    throw new SabreRequestError('SABRE_RESPONSE_UNRECOGNISED');
  } finally {
    reader.releaseLock();
  }
}

async function request(c: SabreConnection, path: string, input: RequestInit) {
  try {
    return await fetch(sabreEndpoints[c.SABRE_ENVIRONMENT].rest + path, {
      ...input,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
  } catch (error) {
    if (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))
      throw new SabreRequestError('SABRE_TIMEOUT');
    throw new SabreRequestError('SABRE_UNAVAILABLE');
  }
}

@Injectable()
export class SabreClient implements SabreProvider {
  private readonly cache = new Map<string, Token>();
  private readonly renewals = new Map<string, Promise<Token>>();
  private inFlight = 0;
  private cooldown = 0;
  private readonly settings: ReturnType<typeof parseSabreConnection>;

  constructor(config: ApiConfigService) {
    this.settings = parseSabreConnection(config.raw);
  }

  get configuration(): SabreConfiguration {
    if (this.settings.state !== 'configured') return this.settings;
    const c = this.settings.connection;
    return {
      state: 'configured',
      connection: {
        id: c.SABRE_CONNECTION_ID,
        companyId: c.SABRE_COMPANY_ID,
        pcc: c.SABRE_AUTH_PCC,
        environment: c.SABRE_ENVIRONMENT,
        branchId: c.SABRE_BRANCH_ID ?? null,
        credentialVersion: c.SABRE_CREDENTIAL_VERSION,
        matchDkToPartyCode: c.SABRE_MATCH_DK_TO_PARTY_CODE,
        restMode: c.SABRE_REST_AUTH_MODE,
        soapMode: c.SABRE_SOAP_AUTH_MODE,
      },
    };
  }

  private async renew(c: SabreConnection, key: string) {
    const setup = sabreRestTokenRequest(c);
    const response = await request(c, setup.path, {
      method: 'POST',
      headers: {
        authorization: setup.authorization,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: setup.body,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new SabreRequestError(
        response.status === 400 ? 'SABRE_AUTH_FAILED' : failureCode(response.status, null),
      );
    }
    const parsed = authSchema.safeParse((await jsonBody(response)).body);
    if (!parsed.success) throw new SabreRequestError('SABRE_AUTH_FAILED');
    const lifetime = parsed.data.expires_in * 1000;
    const token = {
      value: parsed.data.access_token,
      usableUntil: Date.now() + lifetime - Math.min(60_000, Math.floor(lifetime / 5)),
    };
    this.cache.set(key, token);
    return token;
  }

  private token(c: SabreConnection, key: string) {
    const current = this.cache.get(key);
    if (current && current.usableUntil > Date.now()) return Promise.resolve(current);
    const pending = this.renewals.get(key);
    if (pending) return pending;
    const renewal = this.renew(c, key).finally(() => {
      this.renewals.delete(key);
    });
    this.renewals.set(key, renewal);
    return renewal;
  }

  async booking(tenant: string, confirmationId: string): Promise<SabreReadResult> {
    const empty = { booking: null, response: null, digest: null, providerCode: null };
    if (this.settings.state !== 'configured')
      return { ...empty, authVerified: false, error: 'SABRE_UNAVAILABLE' };
    const c = this.settings.connection;
    if (this.inFlight >= 4 || this.cooldown > Date.now()) {
      return { ...empty, authVerified: false, error: 'SABRE_RATE_LIMITED' };
    }
    this.inFlight++;
    const key = JSON.stringify([
      tenant,
      c.SABRE_CONNECTION_ID,
      c.SABRE_ENVIRONMENT,
      c.SABRE_ENDPOINT_PROFILE,
      c.SABRE_AUTH_PCC,
      c.SABRE_EPR,
      c.SABRE_REST_AUTH_MODE,
      c.SABRE_CREDENTIAL_VERSION,
    ]);
    let authVerified = false;
    try {
      for (const canRenew of [true, false]) {
        const bearer = await this.token(c, key);
        authVerified = true;
        const response = await request(c, '/v1/trip/orders/getBooking', {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + bearer.value,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({ confirmationId }),
        });
        const { body, digest } = await jsonBody(response).catch((error: unknown) => {
          if (response.ok) throw error;
          return { body: {}, digest: null };
        });
        const code = providerCode(body);
        const expired =
          response.status === 401 &&
          (/error="?invalid_token/i.test(response.headers.get('www-authenticate') ?? '') ||
            (code && invalidTokenCodes.has(code)));
        if (canRenew && expired) {
          if (this.cache.get(key) === bearer) this.cache.delete(key);
          continue;
        }
        const trace = {
          response: redactSabreResponse(body),
          digest,
          providerCode: code,
          authVerified,
        };
        if (!response.ok) {
          if (response.status === 429) {
            const retry = response.headers.get('retry-after');
            this.cooldown =
              Date.now() +
              (retry && /^\d{1,5}$/.test(retry) ? Math.max(1, Math.min(60, Number(retry))) : 3) *
                1000;
          }
          return { ...trace, booking: null, error: failureCode(response.status, code) };
        }
        const booking = normaliseBooking(body);
        if (!booking)
          return {
            ...trace,
            booking: null,
            error: code ? failureCode(response.status, code) : 'SABRE_RESPONSE_UNRECOGNISED',
          };
        return {
          ...trace,
          booking,
          error: booking.warnings.includes('PROVIDER_PARTIAL') ? 'SABRE_PARTIAL' : null,
        };
      }
      return { ...empty, authVerified, error: 'SABRE_AUTH_FAILED' };
    } catch (error) {
      return {
        ...empty,
        authVerified,
        error: error instanceof SabreRequestError ? error.code : 'SABRE_UNAVAILABLE',
      };
    } finally {
      this.inFlight--;
    }
  }
}
