import { describe, expect, it } from 'vitest';
import { subscriberEditionSchema, subscriptionCommandSchema } from '@erp/contracts';
import { deploymentEdition, developmentDhaka } from '../src/config/company-edition';
import {
  allowsDhakaRead,
  allowsDhakaRecords,
  verifyCompanyLocale,
} from '../src/core/tenancy/company-edition';

const bd = { edition: 'BD', baseCurrency: 'BDT', timezone: 'Asia/Dhaka' };
const my = { edition: 'MY', baseCurrency: 'MYR', timezone: 'Asia/Kuala_Lumpur' };
const auth = 'https://127.0.0.1:54887';
const local = {
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  ERP_COMPANY_EDITION: 'BD',
  SUPABASE_URL: auth,
  SUPABASE_AUTH_ISSUER: auth + '/auth/v1',
  SUPABASE_AUTH_JWKS_URL: auth + '/auth/v1/.well-known/jwks.json',
  DATABASE_URL: 'postgres://erp_app_runtime@127.0.0.1:5432/seri_bd_development',
};
describe('Deployment and database edition binding', () => {
  it('keeps standalone HQ independent and subscriptions limited to MY', () => {
    expect(deploymentEdition({}, false)).toBeUndefined();
    expect(deploymentEdition({}, true)).toBe('MY');
    expect(subscriberEditionSchema.safeParse('BD').success).toBe(false);
    const create = subscriptionCommandSchema.options.find(
      (option) => option.shape.action.value === 'create',
    );
    expect(create?.shape.action.value).toBe('create');
    if (!create || !('edition' in create.shape)) throw Error('Missing subscription edition gate');
    expect(create.shape.edition.safeParse('MY').success).toBe(true);
    expect(create.shape.edition.safeParse('BD').success).toBe(false);
  });
  it('requires both an explicit country and a compatible financial profile', () => {
    expect(verifyCompanyLocale('BD', bd)).toEqual(bd);
    expect(verifyCompanyLocale('MY', my)).toEqual(my);
    expect(verifyCompanyLocale('MY', bd)).toBeNull();
    for (const value of [
      my,
      null,
      {},
      undefined,
      { ...bd, edition: undefined },
      { ...bd, timezone: my.timezone },
      { ...bd, baseCurrency: my.baseCurrency },
      { ...bd, edition: 'XX' },
    ]) {
      expect(verifyCompanyLocale('BD', value)).toBeNull();
    }
  });
  it('accepts only the dedicated local BD service tuple', () => {
    expect(deploymentEdition(local, false)).toBe('BD');
    expect(() => deploymentEdition(local, true)).toThrow();
    expect(() => deploymentEdition({ ERP_COMPANY_EDITION: 'unknown' }, false)).toThrow();
    for (const key of Object.keys(local)) {
      expect(() => deploymentEdition({ ...local, [key]: undefined }, false)).toThrow();
    }
    for (const value of [
      local.DATABASE_URL.replace('erp_app_runtime', 'erp_migrator'),
      local.DATABASE_URL.replace('127.0.0.1', 'remote.invalid'),
      local.DATABASE_URL + '?host=remote.invalid',
      local.DATABASE_URL.replace('seri_bd_development', 'other'),
    ])
      expect(() => deploymentEdition({ ...local, DATABASE_URL: value }, false)).toThrow();
  });
});

const company = {
  ...developmentDhaka,
  membershipId: 'test',
  companyCode: 'DAC',
  companyLegalName: 'Test',
  baseCurrency: 'BDT',
  membershipStatus: 'active' as const,
  companyStatus: 'active' as const,
};
const ctx = {
  ...developmentDhaka,
  isPlatformAdmin: false,
  scopeLevel: 'company' as const,
  memberships: { companyMemberships: [company] },
};
const ticket = '/api/v1/travel/ticketing/';
describe('Isolated Bangladesh API', () => {
  it('only expands records for the local company and never for financial commands', () => {
    const call = (method: string, path: string, mfa = 'aal2') =>
      allowsDhakaRecords(
        ctx,
        method,
        ticket + path,
        { view: 'receivables', id: company.companyId },
        mfa,
      );
    expect(call('POST', 'sales-register', 'aal1')).toBe(true);
    expect(call('GET', 'reports/:view')).toBe(true);
    expect(call('PATCH', 'parties/:id')).toBe(true);
    expect(call('PATCH', 'parties/:id', 'aal1')).toBe(false);
    expect(call('POST', 'masters', 'aal1')).toBe(false);
    expect(call('POST', 'masters')).toBe(true);
    for (const endpoint of [
      'documents',
      'documents/:id/post',
      'refunds',
      'vouchers',
      'masters/routine',
      '../masters',
      'masters/',
      'masters?op=post',
      'parties/:id/disable',
    ]) {
      expect(call('POST', endpoint)).toBe(false);
    }
    for (const invalid of [
      null,
      { ...ctx, tenantId: 'foreign' },
      { ...ctx, companyId: 'foreign' },
      { ...ctx, isPlatformAdmin: true },
      { ...ctx, scopeLevel: 'branch' as const },
    ]) {
      expect(allowsDhakaRecords(invalid, 'POST', ticket + 'masters', {}, 'aal2')).toBe(false);
    }
    expect(
      allowsDhakaRecords(ctx, 'GET', '/api/v1/companies/:id', { id: company.tenantId }, 'aal2'),
    ).toBe(false);
    expect(
      allowsDhakaRecords(ctx, 'GET', ticket + 'reports/:view', { view: '../masters' }, 'aal2'),
    ).toBe(false);
  });
  it('permits membership discovery and exact scoped reads', () => {
    const unscoped = { ...ctx, companyId: null, scopeLevel: null };
    expect(allowsDhakaRead(unscoped, 'GET', '/api/v1/me/companies', undefined)).toBe(true);
    expect(allowsDhakaRead(unscoped, 'GET', ticket + 'masters', undefined)).toBe(false);
    expect(allowsDhakaRead(ctx, 'GET', ticket + 'reports/:view', 'dashboard')).toBe(true);
    expect(allowsDhakaRead(ctx, 'GET', ticket + 'reports/:view', 'other')).toBe(false);
    for (const route of [
      ticket + 'masters',
      ticket + 'lookups',
      ticket + 'reports/ticket-issuance',
      '/api/v1/me/permissions',
    ]) {
      expect(allowsDhakaRead(ctx, 'GET', route, undefined)).toBe(true);
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
        expect(allowsDhakaRead(ctx, method, route, undefined)).toBe(false);
    }
    expect(allowsDhakaRead(ctx, 'POST', ticket + 'documents', undefined)).toBe(false);
    expect(allowsDhakaRead(ctx, 'GET', '/api/v1/companies', undefined)).toBe(false);
  });
  it('fails closed on missing, inactive, ambiguous and foreign memberships', () => {
    for (const invalid of [
      null,
      { ...ctx, tenantId: 'other' },
      { ...ctx, companyId: 'other' },
      { ...ctx, isPlatformAdmin: true },
      { ...ctx, memberships: { companyMemberships: [] } },
      { ...ctx, memberships: { companyMemberships: [company, company] } },
      {
        ...ctx,
        memberships: { companyMemberships: [{ ...company, membershipStatus: 'revoked' as const }] },
      },
      { ...ctx, memberships: { companyMemberships: [{ ...company, companyId: 'other' }] } },
    ])
      expect(allowsDhakaRead(invalid, 'GET', ticket + 'masters', undefined)).toBe(false);
  });
});
