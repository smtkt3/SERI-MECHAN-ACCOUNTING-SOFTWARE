import { describe, it, expect } from 'vitest';
import {
  accessSections,
  dashboardSalesInsightsSchema,
  ticketReceiptOptionsSchema,
  ticketSaleRegisterSchema,
  ticketIssuanceSummarySchema,
  exceptionSummarySchema,
  sabreIndexSchema,
} from '@erp/contracts';
import { screenData } from '../ui-test/screen-data';
import { scenario, testCompany } from '../ui-test/scenario';
import { GET, POST, PATCH, PUT, DELETE } from '../app/api/[...blocked]/route';
import { localDay } from '../../src/shared/format';
describe('Bangladesh isolated UI', () => {
  it('offers an empty flight report without accepting evidence or mail commands', () => {
    const read = { action: 'flight', asOf: '2026-12-26' };
    expect(screenData('local/mail', 'POST', {}, read)).toEqual({
      flight: { rows: [], asOf: read.asOf, currency: 'BDT', canVerify: false, outstanding: '0' },
    });
    expect(
      screenData(
        'local/mail',
        'POST',
        {},
        {
          ...read,
          confirm: {
            state: 'flown',
            operation: testCompany.id,
            reason: 'Test manifest',
            selected: [
              {
                sale: testCompany.id,
                ticket: '9999999999999',
                line: 1,
                version: 0,
                travel: read.asOf,
              },
            ],
          },
        },
      ),
    ).toBeUndefined();
    expect(screenData('local/mail', 'POST', {}, { action: 'view' })).toBeUndefined();
  });
  it('never handles a command or simulates a successful posting', () => {
    for (const path of [
      'accounting/journal-workflows/direct',
      'accounting/financial-years',
      'travel/ticketing/documents',
      'travel/ticketing/documents/123/post',
      'travel/ticketing/masters',
      'travel/ticketing/refunds',
      'travel/ticketing/parties',
      'finance/cheques',
      'unknown',
      'users',
      'roles',
      'accounting/configuration/refund-policy',
      'business/payroll/employees',
      'business/payroll/settings',
      'business/payroll/settings/approve',
      'business/payroll/runs',
      'business/payroll/runs/01937000-0011-7000-8000-000000000018/review',
      'business/payroll/runs/01937000-0011-7000-8000-000000000018/release',
    ]) {
      for (const method of ['POST', 'PATCH', 'PUT', 'DELETE'])
        expect(screenData(path, method, {}, { amount: '1.00' })).toBeUndefined();
    }
  });
  it('denies direct HTTP requests to the gateway for all exported methods', async () => {
    for (const handler of [GET, POST, PATCH, PUT, DELETE]) {
      const response = handler();
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'BD_UI_TEST_ONLY' });
    }
  });
  it('has distinct test IDs and every navigation requirement', () => {
    expect(testCompany.id).toMatch(/^fefefefe-/);
    expect(testCompany.tenantId).toMatch(/^fefefefe-/);
    expect(scenario.profile.timezone).toBe('Asia/Dhaka');
    expect(localDay(scenario.profile.timezone, new Date('2026-12-15T17:30:00Z'))).toBe(
      '2026-12-15',
    );
    for (const section of accessSections)
      expect(scenario.capabilities.permissions).toEqual(expect.arrayContaining(section.requires));
  });
  it('keeps the receipt and walk-in lookups usable on an empty test ledger', () => {
    expect(screenData('travel/ticketing/cash-customers/phone', 'POST')).toEqual({
      items: [],
      hasMore: false,
    });
    expect(screenData('travel/ticketing/open-items/' + testCompany.id, 'GET')).toEqual([]);
    expect(screenData('travel/ticketing/open-items/' + testCompany.id, 'POST')).toBeUndefined();
  });
  it('uses Malaysia read contracts and displays the normal direct voucher controls', () => {
    const read = (path: string) => screenData('travel/ticketing/' + path, 'GET');
    const options = ticketReceiptOptionsSchema.parse(read('masters/receipt-options'));
    expect(options.routes[0]?.details?.carrierId).toBe(options.carriers[0]?.id);
    expect(options.routes[0]?.details?.sectorId).toBe(options.sectors[0]?.id);
    const report = read('reports/dashboard') as { currency: string; salesInsights: unknown };
    expect(report.currency).toBe('BDT');
    expect(dashboardSalesInsightsSchema.parse(report.salesInsights).weekly.buckets).toHaveLength(7);
    expect(ticketIssuanceSummarySchema.parse(read('reports/ticket-issuance')).total).toBe(0);
    expect(
      exceptionSummarySchema.parse(screenData('operations/exceptions/summary', 'GET')).open,
    ).toBe(0);
    expect(
      sabreIndexSchema.parse(screenData('travel/ticketing/sabre/search', 'POST')).items,
    ).toEqual([]);
    expect(
      ticketSaleRegisterSchema.parse(
        screenData('travel/ticketing/sales-register', 'POST', {}, { page: '1', pageSize: '50' }),
      ).items,
    ).toEqual([]);
    expect(screenData('accounting/journal-workflows/direct', 'GET')).toMatchObject({
      kinds: expect.arrayContaining(['receipt', 'journal', 'contra', 'payment', 'receive']),
    });
  });
});
