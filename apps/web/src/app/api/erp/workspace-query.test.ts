import { afterEach, describe, expect, it, vi } from 'vitest';
import { dhakaRecordOperation } from '@erp/contracts';
import { GET, POST } from './[...path]/route';

vi.mock('@/shared/server/staff-login', () => ({}));
vi.mock('@/shared/server/http', () => ({
  problem: (status: number, code: string) => Response.json({ code }, { status }),
  protectsMutation: (request: Request) => request.headers.get('x-erp-action') === 'same-origin',
  requestJson: (request: Request) => request.json(),
}));
vi.mock('@/shared/server/session', () => ({
  currentSession: async () => ({ token: 'synthetic', generation: 'test' }),
  isCurrentSession: async () => true,
}));
const privateScope = vi.hoisted(() =>
  vi.fn<() => { tenantId: string; companyId: string } | undefined>(),
);
vi.mock('@/shared/server/settings', () => ({
  webSettings: () => ({ api: 'https://api.example.invalid', privateScope: privateScope() }),
}));
vi.mock('@/shared/server/request-trace', () => ({
  traced: (_name: string, handler: unknown) => handler,
  requestId: () => 'test',
  traceOperation: vi.fn(),
}));

const tenant = '019b4a00-0faa-7000-8000-000000000001';
const company = '019b4a00-0faa-7000-8001-000000000001';
const drafts = 'travel/ticketing/parties/019b4a00-0faa-7000-8002-000000000001/advance-drafts';
const get = (path: string, query: string) =>
  GET(
    new Request(
      'https://app.example.invalid/api/erp/' +
        path +
        '?tenant=' +
        tenant +
        '&company=' +
        company +
        '&' +
        query,
      { headers: { 'x-workspace-session': 'test' } },
    ),
    { params: Promise.resolve({ path: path.split('/') }) },
  );

describe('Scoped accounting queries', () => {
  afterEach(() => {
    privateScope.mockReset();
    vi.unstubAllGlobals();
  });

  it('pins private discovery and rejects another company or a repeated scope before forwarding', async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ items: [] }));
    vi.stubGlobal('fetch', send);
    privateScope.mockReturnValue({ tenantId: tenant, companyId: company });
    const discover = await GET(
      new Request('https://bd-private.seritrip.com/api/erp/me/companies', {
        headers: { 'x-workspace-session': 'test' },
      }),
      { params: Promise.resolve({ path: ['me', 'companies'] }) },
    );
    expect(discover.status).toBe(200);
    const headers = new Headers(send.mock.calls[0]?.[1]?.headers);
    expect(headers.get('x-tenant-id')).toBe(tenant);
    expect(headers.get('x-company-id')).toBe(company);
    expect((await get(drafts, 'company=' + company)).status).toBe(403);
    privateScope.mockReturnValue({
      tenantId: tenant,
      companyId: '019b4a00-0faa-7000-8001-000000000002',
    });
    expect((await get(drafts, '')).status).toBe(403);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('forwards the agent code on the exact scoped list route only', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [] }));
    vi.stubGlobal('fetch', send);
    expect((await get(drafts, 'code=AG-001')).status).toBe(200);
    const [url, options] = send.mock.calls[0] ?? [];
    expect(url).toMatchObject({
      href: 'https://api.example.invalid/api/v1/' + drafts + '?code=AG-001',
    });
    expect(new Headers(options?.headers).get('x-company-id')).toBe(company);
    expect((await get(drafts, 'code=AG-001&code=AG-002')).status).toBe(400);
    expect((await get(drafts, 'code=AG-001&status=active')).status).toBe(400);
    expect((await get('travel/ticketing/masters', 'code=AG-001')).status).toBe(400);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('reads the saved review by statement hash without widening ledger filters', async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', send);
    const path = 'accounting/bank-reconciliations/019b4a00-0faa-7000-8003-000000000001';
    const query = 'statementHash=' + 'a'.repeat(64);
    expect((await get(path, query)).status).toBe(200);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      href: 'https://api.example.invalid/api/v1/' + path + '?' + query,
    });
    expect((await get(path, query + '&code=AG-001')).status).toBe(400);
    expect((await get(path + '/ledger', query)).status).toBe(400);
    expect((await get(path + '/ledger', 'from=2026-01-01&to=2026-01-31&limit=100')).status).toBe(
      200,
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('routes the same scoped submissions, decisions and posting actions in both editions', async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', send);
    const id = '019b4a00-0faa-7000-8003-000000000001';
    const actions = (base: string, names: string[]) =>
      names.map((action) => base + '/' + id + '/' + action);
    const paths = [
      'accounting/journal-workflows/direct',
      'accounting/journal-workflows/reversals',
      ...actions('accounting/journal-workflows', [
        'submit',
        'review',
        'approve',
        'reject',
        'withdraw',
        'cancel',
        'post',
        'reconcile',
      ]),
      'accounting/payment-approvals/invoices',
      'accounting/payment-approvals/' + id + '/decision',
      'accounting/service-vouchers/invoice',
      'accounting/service-vouchers/activity',
      'travel/ticketing/documents',
      ...actions('travel/ticketing/documents', [
        'check',
        'submit',
        'approve',
        'post',
        'cancel',
        'withdraw',
        'ticket-changes',
      ]),
      'travel/ticketing/cards',
      'travel/ticketing/party-transfers',
      'travel/ticketing/vouchers',
      'travel/ticketing/refunds',
      ...actions('travel/ticketing/refunds', ['discard', 'submit', 'approve', 'post', 'withdraw']),
      'finance/cheques',
      'business/payroll/settings/approve',
      'business/payroll/runs',
      'business/payroll/advances',
      'business/payroll/preview',
      'business/payroll/attendance',
      ...actions('business/payroll/advances', ['review', 'release']),
      ...actions('business/payroll/runs', ['review', 'release']),
    ];
    for (const suffix of ['', '/settings', '/options', '/operations/' + id]) {
      expect(dhakaRecordOperation('GET', 'travel/ticketing/cards' + suffix, company)).toBe(
        'workspace-read',
      );
    }
    expect(dhakaRecordOperation('GET', 'travel/ticketing/party-transfers', company)).toBe(
      'workspace-read',
    );
    for (const path of paths) {
      expect(dhakaRecordOperation('POST', path, company), path).toMatch(/-write$/);
      const result = await POST(
        new Request(
          'https://app.example.invalid/api/erp/' +
            path +
            '?tenant=' +
            tenant +
            '&company=' +
            company,
          {
            method: 'POST',
            headers: { 'x-workspace-session': 'test', 'x-erp-action': 'same-origin' },
            body: JSON.stringify({ operationId: id }),
          },
        ),
        { params: Promise.resolve({ path: path.split('/') }) },
      );
      expect(result.status, path).toBe(200);
      const [url, options] = send.mock.calls.at(-1) ?? [];
      expect(url).toMatchObject({ href: 'https://api.example.invalid/api/v1/' + path });
      expect(new Headers(options?.headers).get('x-company-id')).toBe(company);
      expect(options?.method).toBe('POST');
    }
    expect(send).toHaveBeenCalledTimes(paths.length);
  });
});
