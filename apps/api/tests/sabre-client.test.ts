import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnv, parseSabreConnection } from '@erp/config';
import { ApiConfigService } from '../src/config/api-config.service';
import {
  SabreClient,
  sabreRestTokenRequest,
} from '../src/modules/ticketing/infrastructure/sabre-client';
import { redactSabreResponse } from '../src/modules/ticketing/infrastructure/sabre-booking';

const syntheticPassword = 'pass+&%=\u2603 fixture ';
const profile = {
  SABRE_ENABLED: 'true',
  SABRE_CONNECTION_ID: '01937000-0000-7000-8005-000000000099',
  SABRE_COMPANY_ID: '01937000-0000-7000-8001-000000000001',
  SABRE_ENVIRONMENT: 'CERT',
  SABRE_AUTH_PCC: 'T9ST',
  SABRE_ALLOWED_TARGET_PCCS_JSON: '["T9ST"]',
  SABRE_EPR: '000019',
  SABRE_API_PASSWORD: syntheticPassword,
  SABRE_REST_AUTH_MODE: 'OAUTH_V2_EPR',
  SABRE_REST_DOMAIN: 'AA',
} as const;
function connection(overrides: Record<string, string> = {}) {
  const result = parseSabreConnection({ ...profile, ...overrides });
  if (result.state !== 'configured') throw new Error('Test connection is invalid.');
  return result.connection;
}
function makeClient(overrides: Record<string, string> = {}) {
  return new SabreClient(
    new ApiConfigService(parseEnv({ NODE_ENV: 'test', ...profile, ...overrides })),
  );
}
const utf8 = (value: string) => Buffer.from(value, 'base64').toString('utf8');
const token = (value: string, expires = 300) =>
  Response.json({ access_token: value, token_type: 'bearer', expires_in: expires });
const untouched = () =>
  Response.json({ bookingId: 'SYN001', isTicketed: false, travelers: [], flightTickets: [] });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Sabre transport', () => {
  it('constructs literal V1 REST v2 identity and two layers of Base64 without altering the password', () => {
    const request = sabreRestTokenRequest(connection());
    const [encodedId, encodedPass] = utf8(request.authorization.slice(6)).split(':');
    expect(utf8(encodedId ?? '')).toBe('V1:000019:T9ST:AA');
    expect(utf8(encodedPass ?? '')).toBe(syntheticPassword);
    expect(request.path).toBe('/v2/auth/token');
    expect(request.body.toString()).toBe('grant_type=client_credentials');
  });

  it('uses the distinct v3 application pair and correctly encodes special characters in the form', () => {
    const request = sabreRestTokenRequest(
      connection({
        SABRE_REST_AUTH_MODE: 'OAUTH_V3_APPLICATION_EPR',
        SABRE_APPLICATION_CLIENT_ID: 'synthetic-app',
        SABRE_APPLICATION_CLIENT_SECRET: 'pair+&%=',
      }),
    );
    expect(utf8(request.authorization.slice(6))).toBe('synthetic-app:pair+&%=');
    expect(request.path).toBe('/v3/auth/token');
    expect(new URLSearchParams(request.body.toString()).get('password')).toBe(syntheticPassword);
    expect(request.body.get('username')).toBe('000019-T9ST-AA');
  });

  it('fails closed on incomplete, misrouted or unprovisioned config without serialising secret values', () => {
    const result = parseSabreConnection({
      ...profile,
      SABRE_REST_AUTH_MODE: 'OAUTH_V3_APPLICATION_EPR',
      SABRE_REST_BASE_URL: 'https://api.platform.sabre.com',
      SABRE_SOAP_AUTH_MODE: 'SESSION_V2',
      SABRE_SOAP_DOMAIN: '',
    });
    expect(result).toMatchObject({
      state: 'invalid',
      fields: expect.arrayContaining([
        'SABRE_REST_BASE_URL',
        'SABRE_APPLICATION_CLIENT_ID',
        'SABRE_APPLICATION_CLIENT_SECRET',
        'SABRE_SOAP_DOMAIN',
      ]),
    });
    expect(JSON.stringify(result)).not.toContain(syntheticPassword);
    expect(
      parseSabreConnection({
        ...profile,
        SABRE_ENABLED: 'false',
        SABRE_ALLOWED_TARGET_PCCS_JSON: 'wrong',
      }),
    ).toEqual({ state: 'disabled' });
    expect(
      parseSabreConnection({ ...profile, SABRE_ALLOWED_TARGET_PCCS_JSON: '["ZZ99"]' }).state,
    ).toBe('invalid');
  });

  it('coalesces concurrent renewal and separates tenant and credential epochs', async () => {
    let tokenCalls = 0;
    let time = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => time);
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      expect(path).toMatch(/^https:\/\/api\.cert\.platform\.sabre\.com\//);
      expect(init.redirect).toBe('error');
      if (path.endsWith('/auth/token')) {
        await Promise.resolve();
        tokenCalls++;
        return token('synthetic-token-' + String(tokenCalls), 1);
      }
      return untouched();
    });
    const client = makeClient();
    await Promise.all([client.booking('tenant-a', 'SYN001'), client.booking('tenant-a', 'SYN001')]);
    expect(tokenCalls).toBe(1);
    await client.booking('tenant-b', 'SYN001');
    expect(tokenCalls).toBe(2);
    time = 1900;
    await client.booking('tenant-a', 'SYN001');
    expect(tokenCalls).toBe(3);
    await makeClient({ SABRE_CREDENTIAL_VERSION: 'rotated-2' }).booking('tenant-a', 'SYN001');
    expect(tokenCalls).toBe(4);
  });

  it('renews once for an explicitly invalid token and separates successful auth from forbidden retrieval', async () => {
    let tokenCalls = 0;
    let lookups = 0;
    vi.stubGlobal('fetch', (path: string) => {
      if (path.endsWith('/auth/token'))
        return Promise.resolve(token('token-' + String(++tokenCalls)));
      if (++lookups === 1)
        return Promise.resolve(
          Response.json(
            { error: 'invalid_token' },
            { status: 401, headers: { 'www-authenticate': 'Bearer error="invalid_token"' } },
          ),
        );
      return Promise.resolve(
        Response.json(
          { errors: [{ code: 'ACCESS_DENIED', message: 'excluded private text' }] },
          { status: 403 },
        ),
      );
    });
    const result = await makeClient().booking('tenant-a', 'SYN001');
    expect(result).toMatchObject({
      error: 'SABRE_ACCESS_DENIED',
      authVerified: true,
      providerCode: 'ACCESS_DENIED',
    });
    expect(tokenCalls).toBe(2);
    expect(lookups).toBe(2);
    expect(JSON.stringify(result.response)).not.toContain('excluded private text');
  });

  it('keeps the provider field names for diagnostic evidence and never emits sensitive values', () => {
    const redacted = redactSabreResponse({
      bookingId: 'SYN001',
      flightTickets: [
        {
          number: '0090000010001',
          payment: {
            currencyCode: 'MYR',
            total: '1200.0020',
            creditCard: { number: '1234567890123' },
          },
        },
      ],
      travelers: [{ givenName: 'PRIVATE', identityDocuments: [{ number: 'exclude-identity' }] }],
      access_token: 'exclude-token',
      number: '1234567890123',
      errors: [{ message: 'exclude-fault', code: 'SERVICE_DENIED' }],
    });
    expect(redacted).toMatchObject({
      bookingId: 'SYN001',
      flightTickets: [{ payment: { total: '1200.0020' } }],
      access_token: '[redacted]',
      errors: [{ message: '[redacted]', code: 'SERVICE_DENIED' }],
    });
    expect(JSON.stringify(redacted)).not.toMatch(/PRIVATE|exclude-|1234567890123/);
  });
});
