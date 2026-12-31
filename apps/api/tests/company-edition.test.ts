import { describe, expect, it } from 'vitest';
import {
  dhakaRecordOperation,
  subscriberEditionSchema,
  subscriptionCommandSchema,
} from '@erp/contracts';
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
  it('restricts business controls to the four approved areas in the company workspace', () => {
    const route = '/api/v1/business/controls/:area';
    const call = (method: string, area: string, assurance: string, enabled = true) =>
      allowsDhakaRecords(ctx, method, route, { area }, assurance, false, false, enabled);
    for (const area of ['daily-cash', 'collections', 'fixed-assets', 'profit-leakage']) {
      expect(call('GET', area, 'aal1')).toBe(true);
      expect(call('GET', area, 'aal1', false)).toBe(false);
      expect(call('POST', area, 'aal2')).toBe(true);
      expect(call('POST', area, 'aal1')).toBe(false);
    }
    expect(call('GET', 'unknown', 'aal2')).toBe(false);
    expect(call('POST', '../other', 'aal2')).toBe(false);
  });

  it('limits travel records to reporting and directory commands', () => {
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
  it('allows only the local payroll operations with the feature enabled and write assurance', () => {
    const root = '/api/v1/business/payroll';
    const params = { id: company.companyId };
    expect(allowsDhakaRecords(ctx, 'GET', root, params, 'aal1')).toBe(false);
    expect(allowsDhakaRecords(ctx, 'GET', root + '/runs/:id', params, 'aal1', true)).toBe(true);
    for (const path of [
      '/employees',
      '/settings',
      '/settings/approve',
      '/runs',
      '/runs/:id/review',
      '/runs/:id/release',
    ]) {
      expect(allowsDhakaRecords(ctx, 'POST', root + path, params, 'aal2', true)).toBe(true);
      expect(allowsDhakaRecords(ctx, 'POST', root + path, params, 'aal1', true)).toBe(false);
    }
    for (const path of ['/runs/:id/post', '/../settings', '/runs/:id/release/']) {
      expect(allowsDhakaRecords(ctx, 'POST', root + path, params, 'aal2', true)).toBe(false);
    }
    expect(
      allowsDhakaRecords(ctx, 'POST', root + '/runs/:id/release', { id: 'unknown' }, 'aal2', true),
    ).toBe(false);
    expect(
      allowsDhakaRecords({ ...ctx, companyId: 'foreign' }, 'GET', root, params, 'aal2', true),
    ).toBe(false);
  });
  it('keeps both approval inboxes available to the relay under their own feature gates', () => {
    const inbox = 'accounting/payment-approvals';
    const fallback = 'accounting/journal-workflows';
    expect(dhakaRecordOperation('GET', inbox, company.companyId)).toBe('service-read');
    expect(dhakaRecordOperation('GET', fallback, company.companyId)).toBe('workspace-read');
    const get = (path: string, services: boolean, workspace: boolean) =>
      allowsDhakaRecords(ctx, 'GET', '/api/v1/' + path, {}, 'aal1', false, services, workspace);
    expect(get(inbox, true, true)).toBe(true);
    expect(get(fallback, true, true)).toBe(true);
    expect(get(inbox, false, true)).toBe(false);
    expect(get(fallback, true, false)).toBe(false);
  });
  it('requires the isolated records workspace switch, scope and assurance for common operations', () => {
    const params = {
      id: company.companyId,
      reviewId: company.tenantId,
      revision: '2',
      action: 'submit',
    };
    for (const [method, path, write] of [
      ['GET', 'travel/ticketing/compare'],
      ['GET', 'travel/ticketing/compare/sources'],
      ['GET', 'travel/ticketing/operations/:id'],
      ['GET', 'travel/ticketing/masters/routine/parties/:id/profile', true],
      ['GET', 'travel/ticketing/masters/routine/operations/:id', true],
      ['POST', 'travel/ticketing/masters/routine/parties', true],
      ['GET', 'travel/ticketing/vouchers/:id'],
      ['GET', 'travel/ticketing/collection-sources/:id'],
      ['GET', 'travel/ticketing/refunds/compare'],
      ['POST', 'travel/ticketing/refunds/search'],
      ['POST', 'travel/ticketing/refunds/sources/search'],
      ['POST', 'travel/ticketing/documents', true],
      ['PATCH', 'travel/ticketing/documents/:id', true],
      ['POST', 'travel/ticketing/documents/:id/:action', true],
      ['POST', 'travel/ticketing/documents/:id/ticket-changes', true],
      ['POST', 'travel/ticketing/vouchers', true],
      ['POST', 'travel/ticketing/refunds', true],
      ['POST', 'travel/ticketing/refunds/:id/withdraw', true],
      ['GET', 'accounting/ledger/financial-statements'],
      ['GET', 'accounting/journal-workflows/:id/revisions/:revision'],
      ['GET', 'accounting/journal-workflows/:id/reviews/:reviewId'],
      ['GET', 'accounting/accounts/groups'],
      ['GET', 'accounting/financial-years/:id/periods'],
      ['GET', 'accounting/close-reviews/:id'],
      ['POST', 'accounting/bank-reconciliations/:id', true],
      ['POST', 'accounting/payment-approvals/settings', true],
      ['POST', 'accounting/journal-workflows/:id/submit', true],
      ['PATCH', 'accounting/journal-workflows/:id/draft', true],
      ['PUT', 'accounting/currencies', true],
      ['GET', 'users/:id/company-access'],
      ['GET', 'operations/exceptions/summary'],
      ['GET', 'operations/calendar/accounts'],
      ['POST', 'operations/calendar', true],
      ['POST', 'operations/chat', true],
      ['PATCH', 'operations/exceptions/:id', true],
      ['POST', 'assets/register', true],
      ['POST', 'finance/cheques/search'],
      ['POST', 'finance/cheques', true],
    ] as const) {
      const route = '/api/v1/' + path;
      expect(allowsDhakaRead(ctx, method, route, undefined), path).toBe(false);
      expect(allowsDhakaRecords(ctx, method, route, params, 'aal2', true, true), path).toBe(false);
      const run = (scope: typeof ctx, assurance?: string) =>
        allowsDhakaRecords(scope, method, route, params, assurance, false, false, true);
      expect(run(ctx, 'aal2'), path).toBe(true);
      expect(run(ctx, 'aal1'), path).toBe(!write);
      expect(run(ctx), path).toBe(!write);
      expect(run({ ...ctx, memberships: { companyMemberships: [] } }, 'aal2'), path).toBe(false);
      expect(run({ ...ctx, isPlatformAdmin: true }, 'aal2'), path).toBe(false);
    }
  });
  it('rejects alternate scopes, malformed paths, external operations and unsupported commands', () => {
    const params = { id: company.companyId };
    const run = (
      method: string,
      path: string,
      values: Parameters<typeof allowsDhakaRecords>[3] = params,
    ) => allowsDhakaRecords(ctx, method, '/api/v1/' + path, values, 'aal2', false, false, true);
    for (const [method, path] of [
      ['POST', 'accounting/service-vouchers/invoice'],
      ['GET', 'accounting/ledger/journals'],
      ['POST', 'accounting/payment-approvals/:id/decision'],
      ['POST', 'business/payroll/runs/:id/release'],
      ['POST', 'travel/ticketing/masters/routine'],
      ['POST', 'travel/ticketing/vouchers/:id/myinvois-sandbox-status'],
      ['GET', 'integrations/portal-settings'],
      ['POST', 'integrations/bsp/worker/claim'],
      ['POST', 'operations/calendar/worker/claim'],
      ['GET', 'operations/chat'],
      ['POST', 'operations/chat/other'],
      ['POST', 'travel/ticketing/sabre/retrieve'],
      ['POST', 'accounting/account-templates/:id/apply'],
      ['POST', 'accounting/journal-workflows/:id/post-now'],
      ['PATCH', 'workspace-authenticator'],
      ['POST', 'subscriptions'],
      ['POST', 'platform/users/:id/activate'],
      ['POST', 'users/:id/password-reset'],
      ['POST', 'roles'],
      ['POST', 'invitations'],
      ['POST', 'companies'],
      ['PUT', 'travel/ticketing/documents'],
      ['DELETE', 'operations/exceptions/:id'],
      ['GET', 'operations/exceptions/../calendar'],
      ['GET', 'operations/exceptions/%2E%2E/calendar'],
      ['GET', 'operations/calendar?tenant=foreign'],
      ['GET', 'operations/calendar/'],
    ] as const)
      expect(run(method, path), path).toBe(false);
    expect(run('GET', 'companies/:id', { id: company.tenantId })).toBe(false);
    expect(run('GET', 'operations/exceptions/:id', { id: 'policy' })).toBe(false);
    expect(run('GET', 'accounting/journal-workflows/:id/reviews/:reviewId', params)).toBe(false);
    for (const revision of ['0', '01', '-1', '1/2', '10000000000']) {
      expect(
        run('GET', 'accounting/journal-workflows/:id/revisions/:revision', { ...params, revision }),
      ).toBe(false);
    }
    for (const action of ['direct', 'ticket-changes', 'check/../submit', 'post?', '']) {
      expect(run('POST', 'travel/ticketing/documents/:id/:action', { ...params, action })).toBe(
        false,
      );
    }
  });
  it('limits service invoices to the enabled local records company and verified writes', () => {
    const root = '/api/v1/accounting/service-vouchers';
    const approvals = '/api/v1/accounting/payment-approvals';
    const params = { id: company.companyId };
    const ledger = '/api/v1/accounting/ledger/';
    for (const route of [
      root,
      approvals,
      approvals + '/:id',
      '/api/v1/accounting/accounts',
      ledger + 'account',
      ledger + 'management',
      ledger + 'trial-balance',
      ledger + 'journals',
      ledger + 'journals/:id',
      '/api/v1/accounting/journal-workflows/:id/approval-context',
    ]) {
      expect(allowsDhakaRecords(ctx, 'POST', route, params, 'aal2', true, true)).toBe(false);
      expect(
        allowsDhakaRecords(
          { ...ctx, companyId: 'foreign' },
          'GET',
          route,
          params,
          'aal2',
          true,
          true,
        ),
      ).toBe(false);
      expect(allowsDhakaRecords(ctx, 'GET', route, params, 'aal1', true, false)).toBe(false);
      expect(allowsDhakaRecords(ctx, 'GET', route, params, 'aal1', false, true)).toBe(true);
      expect(allowsDhakaRead(ctx, 'GET', route, undefined)).toBe(false);
    }
    for (const route of [
      root + '/template',
      root + '/invoice',
      root + '/activity',
      approvals + '/:id/decision',
    ]) {
      expect(allowsDhakaRecords(ctx, 'POST', route, params, 'aal2', false, true)).toBe(true);
      expect(allowsDhakaRecords(ctx, 'POST', route, params, 'aal1', true, true)).toBe(false);
      expect(
        allowsDhakaRecords(
          { ...ctx, companyId: 'foreign' },
          'POST',
          route,
          params,
          'aal2',
          true,
          true,
        ),
      ).toBe(false);
    }
    expect(
      allowsDhakaRecords(
        ctx,
        'GET',
        ledger + 'journals/:id',
        { id: 'invalid' },
        'aal2',
        true,
        true,
      ),
    ).toBe(false);
    for (const route of [
      root + '/post',
      approvals + '/settings',
      approvals + '/:id/post',
      '/api/v1/accounting/journal-workflows/direct',
    ]) {
      expect(allowsDhakaRecords(ctx, 'POST', route, params, 'aal2', true, true)).toBe(false);
    }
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
