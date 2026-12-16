import { describe, expect, it } from 'vitest';
import { editionRehearsalRequestSchema, subscriptionRequestSchema } from '@erp/contracts';
import { resolveEditionRehearsal, rehearsalIdentity } from '../src/config/edition-rehearsal';

const local = {
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  ERP_EDITION_REHEARSAL: '1',
  ERP_SUBSCRIPTIONS_LOCAL: '1',
  MFA_ENFORCEMENT_MODE: 'enforced',
  SUPABASE_URL: rehearsalIdentity,
  SUPABASE_AUTH_ISSUER: rehearsalIdentity + '/auth/v1',
  SUPABASE_AUTH_JWKS_URL: rehearsalIdentity + '/auth/v1/.well-known/jwks.json',
  DATABASE_URL: 'postgresql://erp_app_runtime@127.0.0.1:5432/seri_edition_rehearsal',
};
const requestId = '019b4a00-0faa-7000-8000-000000000068';
const create = {
  action: 'create',
  edition: 'BD',
  name: 'Dhaka Test',
  code: 'dhaka',
  owner: 'Owner',
  phone: '',
  address: '',
  registration: '',
  email: 'owner@example.invalid',
  start: '2026-12-01',
  end: '2026-12-31',
  plan: 'Test',
  cycle: 'Monthly',
  price: '36.00',
  seats: 2,
  branches: 1,
  trial: true,
};
describe('Local edition rehearsal boundary', () => {
  it('fails closed on partial, hosted and password-only profiles', () => {
    expect(resolveEditionRehearsal({})).toBe(false);
    expect(resolveEditionRehearsal(local)).toBe(true);
    for (const field of Object.keys(local)) {
      expect(() => resolveEditionRehearsal({ ...local, [field]: undefined })).toThrow();
    }
    for (const env of [
      { NODE_ENV: 'staging' },
      { ERP_SUBSCRIPTIONS_HOSTED: '1' },
      { PLATFORM_TEST_PROFILE: '1' },
      { ERP_SUBSCRIBER_RESEND_KEY: 'unavailable' },
      { ERP_COMPANY_EDITION: 'MY' },
      { DATABASE_URL: local.DATABASE_URL + '?host=other.invalid' },
      { DATABASE_URL: local.DATABASE_URL.replace('127.0.0.1', 'other.invalid') },
      { DATABASE_URL: local.DATABASE_URL.replace('erp_app_runtime', 'erp_migrator') },
    ])
      expect(() => resolveEditionRehearsal({ ...local, ...env })).toThrow();
  });
  it('requires valid dates, exact prices, approved editions and synthetic contacts', () => {
    const parse = (input: object) =>
      editionRehearsalRequestSchema.safeParse({ requestId, command: { ...create, ...input } })
        .success;
    expect(parse({})).toBe(true);
    expect(parse({ edition: 'MY' })).toBe(true);
    expect(subscriptionRequestSchema.safeParse({ requestId, command: create }).success).toBe(false);
    for (const field of ['email', 'contactEmail', 'billingEmail']) {
      expect(parse({ [field]: 'client@example.org' })).toBe(false);
    }
    for (const input of [
      { price: 36 },
      { edition: 'XX' },
      { end: '2026-11-30' },
      { timezone: 'Asia/Dhaka' },
    ]) {
      expect(parse(input)).toBe(false);
    }
  });
});
