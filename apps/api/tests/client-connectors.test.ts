import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { clientRequest } from '@erp/contracts';
import {
  checkClientConnector,
  clientConnectors,
} from '../src/modules/platform/infrastructure/client-connectors';
const tenant = randomUUID(),
  endpoint = 'https://provider.example.invalid/booking';
function connect(url = endpoint) {
  vi.stubEnv(
    'ERP_CLIENT_CONNECTORS',
    JSON.stringify({
      [tenant]: { booking: { endpoint: url, token: 'test-only-opaque-credential' } },
    }),
  );
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it('only contacts a configured tenant provider and validates the returned reference and status', async () => {
  const row = { kind: 'booking', reference: 'DEMO-22', status: 'confirmed' };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json(row))
    .mockResolvedValueOnce(Response.json({ ...row, reference: 'WRONG' }))
    .mockResolvedValueOnce(Response.json({ ...row, status: 'settled' }))
    .mockResolvedValueOnce(Response.json({ ...row, extra: 'sensitive' }))
    .mockResolvedValueOnce(Response.json({ result: 'x'.repeat(5000) }));
  vi.stubGlobal('fetch', fetch);
  connect();
  expect(await checkClientConnector(randomUUID(), 'booking')).toBeNull();
  expect(await checkClientConnector(tenant, 'payment')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(await checkClientConnector(tenant, 'booking')).toEqual({ ok: true });
  expect(fetch.mock.calls[0]?.[0].href).toBe(endpoint + '?health=1');
  expect(await checkClientConnector(tenant, 'booking', 'DEMO-22')).toEqual(row);
  expect(fetch.mock.calls[1]?.[0].href).toBe(endpoint + '?reference=DEMO-22');
  expect(fetch.mock.calls[1]?.[1]).toMatchObject({
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
  });
  for (let i = 0; i < 4; i++)
    expect(await checkClientConnector(tenant, 'booking', 'DEMO-22')).toBeNull();
});
it('rejects browser destinations and unsafe registry entries', () => {
  for (const url of [
    'https://u:p@other.invalid',
    'http://insecure.invalid',
    'https://localhost/api',
    'https://127.0.0.1/',
    'https://test.invalid/?key=secret',
  ]) {
    connect(url);
    expect(clientConnectors(tenant)).toEqual({});
  }
  const req = { requestId: randomUUID(), version: 0, id: tenant };
  for (const change of [
    { type: 'test', kind: 'booking', endpoint },
    { type: 'request', scope: 'admin', minutes: 15, reason: 'Read journals' },
    { type: 'lookup', kind: 'payment', reference: '../secrets' },
    { type: 'save', settings: { booking: true } },
  ]) {
    expect(clientRequest.safeParse({ ...req, change }).success).toBe(false);
  }
});
