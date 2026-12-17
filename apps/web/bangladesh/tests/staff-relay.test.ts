import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { dhakaBspDefaults } from '@erp/contracts';
import { recordsRequest } from '../records/actions';
import { company as companyId, tenant as tenantId } from '../app/backend';
import { erp } from '../ui-test/transport';

vi.mock('../ui-test/identity', () => ({}));
vi.mock('../ui-test/scenario', () => ({}));
vi.mock('../ui-test/screen-data', () => ({}));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'test' }) }),
  headers: async () => new Headers({ host: '127.0.0.1:4868', origin: 'http://127.0.0.1:4868' }),
}));
vi.mock('../../src/shared/server/session', () => ({
  currentSession: async () => ({ token: 'test', generation: 'test' }),
  isCurrentSession: async () => true,
}));
vi.mock('../../src/shared/server/settings', () => ({
  webSettings: () => ({
    synthetic: true,
    app: 'http://127.0.0.1:4868',
    api: 'https://127.0.0.1:54887',
    auth: 'https://127.0.0.1:54887',
  }),
}));

const tenant = { tenantId };
const company = { tenantId, companyId };
const read = { method: 'GET', scope: tenant, path: 'me/permissions', parameters: {} };
const create = {
  ...read,
  path: 'roles',
  method: 'POST',
  body: {
    name: 'Directory reader',
    scopeLevel: 'company',
    permissionCodes: ['travel.master.read'],
  },
};
const relay = (input: object) => recordsRequest('records.test', input);
const send = vi.fn<typeof fetch>();

describe('Bangladesh private records relay', () => {
  beforeEach(() => {
    vi.stubEnv('BD_RELAY', 'x'.repeat(32));
    vi.stubGlobal('fetch', send);
    send.mockReset().mockImplementation(async () => Response.json({}));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('relays only the three authorized Master Entry party operations for this company', async () => {
    const base = 'travel/ticketing/masters/routine';
    for (const input of [
      { ...create, scope: company, path: base + '/parties', body: { kind: 'agent' } },
      { ...read, scope: company, path: base + '/parties/' + companyId + '/profile' },
      { ...read, scope: company, path: base + '/operations/' + companyId },
    ]) {
      expect(await relay(input)).toMatchObject({ ok: true });
      expect(new Headers(send.mock.calls.at(-1)?.[1]?.headers).get('x-company-id')).toBe(companyId);
      expect(await relay({ ...input, scope: tenant })).toMatchObject({ status: 403 });
    }
    expect(await relay({ ...create, scope: company, path: base })).toMatchObject({ status: 403 });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('recovers a transient read once and never retries denied reads or uncertain posting', async () => {
    const path = 'accounting/journal-workflows/' + companyId;
    send.mockRejectedValueOnce(new TypeError('Connection interrupted'));
    await expect(erp('records.test', path, company)).resolves.toEqual({});
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toBe(send.mock.calls[1]?.[0]);
    send.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    await expect(erp('records.test', path, company)).rejects.toMatchObject({ status: 403 });
    expect(send).toHaveBeenCalledTimes(3);
    send.mockRejectedValueOnce(new TypeError('Connection interrupted'));
    await expect(
      erp('records.test', path + '/post', company, {}, { method: 'POST', body: {} }),
    ).rejects.toMatchObject({ status: 503 });
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('accepts inactive feed settings only, without credentials or receiver access', async () => {
    const path = 'integrations/bsp/settings';
    const config = {
      ...dhakaBspDefaults,
      publisher: 'TEST',
      feed: 'SAMPLE',
      agency: 'SYNTHETIC',
      source: 'legacy:SYNTHETIC',
      host: 'example.invalid',
      port: 22,
      directory: '/statements',
      suffix: '.csv',
      fingerprint: 'SHA256:' + 'a'.repeat(43),
      authMode: 'private-key',
      completion: 'unverified',
      encryption: 'none',
      pollSeconds: 300,
      overlapDays: 7,
    };
    const view = { ...read, scope: company, path };
    const save = { ...view, method: 'PATCH', body: { version: 0, config } };
    expect(await relay(view)).toMatchObject({ ok: true });
    expect(await relay(save)).toMatchObject({ ok: true });
    for (const rejected of [
      { ...save, method: 'POST' },
      { ...save, scope: tenant },
      { ...view, parameters: { enabled: 'true' } },
      { ...view, path: 'integrations/bsp/worker/control' },
      ...[
        { enabled: true },
        { secretRef: 'BSP_SFTP_EXTERNAL' },
        { parser: 'synthetic-v1' },
        { token: '' },
      ].map((extra) => ({ ...save, body: { version: 0, config: { ...config, ...extra } } })),
    ])
      expect(await relay(rejected)).toMatchObject({ status: 403 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('sends tenant-only headers only for the permitted role operations', async () => {
    for (const input of [
      read,
      create,
      {
        ...create,
        method: 'PATCH',
        path: 'roles/' + companyId,
        body: { name: 'Staff', version: 1 },
      },
    ]) {
      expect(await relay(input)).toMatchObject({ ok: true });
      const headers = new Headers(send.mock.calls.at(-1)?.[1]?.headers);
      expect(headers.get('x-tenant-id')).toBe(tenantId);
      expect(headers.get('x-bd-mode')).toBe('records');
      expect(headers.has('x-company-id')).toBe(false);
    }
    for (const input of [
      { ...read, scope: company },
      { ...read, scope: company, path: 'roles' },
      {
        ...create,
        scope: company,
        path: 'invitations',
        body: {
          email: 'staff@example.invalid',
          scopeLevel: 'company',
          companyId,
          roleId: tenantId,
        },
      },
      { ...create, scope: company, path: 'invitations/' + companyId + '/cancel', body: {} },
    ]) {
      expect(await relay(input)).toMatchObject({ ok: true });
      expect(new Headers(send.mock.calls.at(-1)?.[1]?.headers).get('x-company-id')).toBe(companyId);
    }
  });

  it('rejects scope changes, other tenant routes, walkthrough writes and external recovery', async () => {
    for (const input of [
      { ...read, scope: undefined },
      { ...read, scope: { tenantId: companyId } },
      { ...read, scope: { ...tenant, branchId: companyId } },
      { ...read, parameters: { companyId } },
      { ...read, path: 'users' },
      { ...read, path: 'roles' },
      { ...create, scope: company },
      { ...create, body: { ...create.body, scopeLevel: 'tenant' } },
      { ...create, body: { ...create.body, code: 'bd_workspace_administrator' } },
      { ...create, scope: company, path: 'users/' + companyId + '/password-reset', body: {} },
    ])
      expect(await relay(input)).toMatchObject({ ok: false, status: 403 });
    expect(await recordsRequest('test', create)).toMatchObject({ ok: false, status: 401 });
    expect(send).not.toHaveBeenCalled();
  });

  it('derives only the known local login names from the scoped staff list', async () => {
    const user = {
      id: companyId,
      displayName: 'Test',
      locale: 'en-BD',
      timezone: 'Asia/Dhaka',
      status: 'active',
      tenantMembershipStatus: 'active',
      version: 1,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const items = [
      'bd-admin@bd.serimechan.localhost',
      'bd-admin@other.invalid',
      'someone@bd.serimechan.localhost',
      null,
    ].map((primaryEmail) => ({ ...user, primaryEmail }));
    send.mockResolvedValueOnce(Response.json({ items, pagination: { page: 1 } }));
    expect(await relay({ ...read, scope: company, path: 'users' })).toMatchObject({
      ok: true,
      data: {
        pagination: { page: 1 },
        items: [
          { username: 'bd-admin' },
          { username: null },
          { username: null },
          { username: null },
        ],
      },
    });
  });
});
