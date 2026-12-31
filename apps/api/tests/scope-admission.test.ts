import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { VerifiedJwtIdentity } from '@erp/contracts';
import type { DatabaseLifecycleService } from '../src/core/database/database-lifecycle.service';
import { FairAdmission } from '../src/core/database/fair-admission';
import type { SecurityAuditWriterService } from '../src/core/security/security-audit-writer.service';
import { TenantScopeResolutionService } from '../src/core/tenancy/tenant-scope-resolution.service';

const identity: VerifiedJwtIdentity = {
  provider: 'supabase',
  authUserId: randomUUID(),
  email: undefined,
  emailVerified: true,
  sessionId: randomUUID(),
  issuer: 'https://example.invalid',
  audience: 'authenticated',
  issuedAtEpochSec: 1,
  expiresAtEpochSec: 2,
  aal: 'aal2',
  amrMethods: ['totp'],
};
const options = {
  allowUnscoped: true,
  allowUnprovisioned: false,
  requestPath: '/api/v1/me/permissions',
};

function fixture() {
  const lookups = new FairAdmission(1, 1, 10_000);
  const payload = {
    user: {
      id: randomUUID(),
      displayName: 'Synthetic staff',
      primaryEmail: null,
      locale: 'en',
      timezone: 'Asia/Dhaka',
      status: 'active',
      isPlatformAdmin: false,
      identityStatus: 'active',
    },
    tenantMemberships: [],
    companyMemberships: [],
    branchMemberships: [],
    roleAssignments: [],
  };
  const query = vi.fn(async () => ({ rows: [{ payload }] }));
  const audit = vi.fn();
  const service = new TenantScopeResolutionService(
    { lookups, getPool: () => ({ query }) } as unknown as DatabaseLifecycleService,
    { recordStandalone: audit } as unknown as SecurityAuditWriterService,
  );
  return { service, lookups, query, audit, payload };
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

it('holds admission until policy resolution finishes and checks identity afresh on release', async () => {
  const { service, lookups, query, audit, payload } = fixture();
  const started = gate();
  const finish = gate();
  const first = service.resolveWithPolicies(identity, {}, options, async (ctx) => {
    expect(ctx?.userId).toBe(payload.user.id);
    started.resolve();
    await finish.promise;
    return true;
  });
  await started.promise;
  const nextPolicy = vi.fn(async () => true);
  const second = service.resolveWithPolicies(identity, {}, options, nextPolicy);
  expect(lookups.snapshot()).toMatchObject({ running: 1, pending: 1 });
  expect(query).toHaveBeenCalledTimes(1);
  payload.user.identityStatus = 'revoked';
  finish.resolve();
  await expect(first).resolves.toBe(true);
  await expect(second).rejects.toMatchObject({ code: 'EXTERNAL_IDENTITY_REVOKED' });
  expect(query).toHaveBeenCalledTimes(2);
  expect(nextPolicy).not.toHaveBeenCalled();
  expect(audit).toHaveBeenCalledOnce();
  expect(lookups.snapshot()).toMatchObject({ running: 0, pending: 0 });
});

it('releases a failed policy check so another subject can proceed without retrying the failed one', async () => {
  const { service, lookups, query } = fixture();
  const failure = new Error('policy unavailable');
  const first = service.resolveWithPolicies(identity, {}, options, async () => {
    throw failure;
  });
  const other = { ...identity, authUserId: randomUUID() };
  const second = service.resolveWithPolicies(
    other,
    {},
    options,
    async (ctx) => ctx?.externalSubject === other.authUserId,
  );
  await expect(first).rejects.toBe(failure);
  await expect(second).resolves.toBe(true);
  expect(query).toHaveBeenCalledTimes(2);
  expect(lookups.snapshot()).toMatchObject({ completed: 1, failed: 1, pending: 0 });
});
