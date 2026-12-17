import { randomUUID } from 'node:crypto';
import { parseEnv } from '@erp/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiConfigService } from '../src/config/api-config.service';
import type { DatabaseLifecycleService } from '../src/core/database/database-lifecycle.service';
import { MyInvoisSandboxClient } from '../src/modules/ticketing/infrastructure/myinvois-sandbox-client';

const profile = {
  tenantId: randomUUID(),
  companyId: randomUUID(),
  clientId: 'test-client',
  clientSecret: 'test-secret',
  issuerTin: 'TESTTIN01',
};
const input = {
  tenantId: profile.tenantId,
  companyId: profile.companyId,
  actorId: randomUUID(),
  invoiceNumber: 'TEST-0001',
  submissionUid: 'TESTSUB001',
  documentUid: 'TESTDOC001',
};

function adapter(edition: 'BD' | 'MY') {
  const db = {
    runInTenantTransaction: async (_scope: unknown, operation: (tx: object) => Promise<void>) =>
      operation({
        companyEdition: { findUnique: async () => ({ edition }) },
        companyPortalSettings: { findUnique: async () => ({ myInvoisEnvironment: 'sandbox' }) },
      }),
  } as unknown as DatabaseLifecycleService;
  const config = new ApiConfigService(
    parseEnv({ NODE_ENV: 'test', MYINVOIS_SANDBOX_PROFILE: JSON.stringify(profile) }),
  );
  return new MyInvoisSandboxClient(config, db);
}

describe('MyInvois Sandbox status lookup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reuses authorization and returns a matched invoice status without provider details', async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(new URL(url).origin).toBe('https://preprod-api.myinvois.hasil.gov.my');
      expect(init?.redirect).toBe('error');
      if (url.endsWith('/connect/token')) {
        expect(init?.body).toBeInstanceOf(URLSearchParams);
        return Response.json({ access_token: 'test-token', expires_in: 3600 });
      }
      expect(init?.headers).toEqual({ Authorization: 'Bearer test-token' });
      return Response.json({
        submissionUid: input.submissionUid,
        documentSummary: [
          {
            uuid: input.documentUid,
            internalId: input.invoiceNumber,
            status: 'Valid',
            issuerTin: profile.issuerTin,
            typeName: 'Invoice',
            receiverName: 'Synthetic private label',
          },
        ],
      });
    });
    vi.stubGlobal('fetch', fetch);
    const client = adapter('MY');
    const first = await client.status(input);
    expect(first).toEqual({
      submissionUid: input.submissionUid,
      documentUid: input.documentUid,
      status: 'Valid',
      checkedAt: expect.any(String),
    });
    await expect(client.status({ ...input, invoiceNumber: 'OTHER-0001' })).rejects.toThrow(
      /does not match/,
    );
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/connect/token'))).toHaveLength(1);
  });

  it('blocks unbound companies and Bangladesh before sending a request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(adapter('MY').status({ ...input, companyId: randomUUID() })).rejects.toThrow(
      /connect sandbox/i,
    );
    await expect(adapter('BD').status(input)).rejects.toThrow(/eligible Malaysian company/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
