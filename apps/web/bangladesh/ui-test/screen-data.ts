import { receiptOptions, lookups } from './reference-data';
import {
  ticketSaleRegisterQuerySchema,
  flightCommand,
  type TicketDashboard,
  type SalesInsightPeriod,
  type DebtCoverage,
  type TicketSaleRegister,
} from '@erp/contracts';
import { localDay } from '../../src/shared/format';
import { testCompany } from './scenario';
import { payrollScreenData } from './payroll-data';
import { voucherExample } from './service-data';

function period(day: string, span: 'week' | 'month' | 'year'): SalesInsightPeriod {
  const end = new Date(day + 'T00:00:00Z');
  const cursor = new Date(end);
  if (span === 'week') cursor.setUTCDate(end.getUTCDate() - 6);
  else cursor.setUTCDate(1);
  if (span === 'year') cursor.setUTCMonth(0);
  const iso = () => cursor.toISOString().slice(0, 10);
  const from = iso();
  const buckets = [];
  while (cursor <= end) {
    buckets.push({ date: iso(), amount: '0', tickets: 0, height: '0' });
    if (span === 'year') cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return {
    from,
    to: day,
    amount: '0',
    tickets: 0,
    average: null,
    agentShare: null,
    buckets,
    agents: [],
    staff: [],
    airlines: [],
  };
}
const coverage: DebtCoverage = {
  configured: false,
  numerical: 'unavailable',
  book: null,
  ticket: '0',
  difference: null,
  sourceCoverage: 'ticket_only',
  catalogueOpening: 'unverified',
  ageing: {
    notDue: '0',
    dueToday: '0',
    days1To30: '0',
    days31To60: '0',
    over60: '0',
    unknown: '0',
  },
};
const currency = 'BDT';
// No persistent store or command executor. Unrecognized commands never yield a success response.
export function screenData(
  path: string,
  method: string,
  query: Record<string, string> = {},
  body?: object,
): unknown {
  if (method === 'POST' && path === 'local/mail') {
    const cmd = flightCommand.safeParse(body);
    if (!cmd.success || cmd.data.confirm) return undefined;
    return {
      flight: { asOf: cmd.data.asOf, currency, canVerify: false, rows: [], outstanding: '0' },
    };
  }
  if (method === 'POST' && path === 'travel/ticketing/sales-register') {
    const parsed = ticketSaleRegisterQuerySchema.safeParse(body);
    if (!parsed.success) return undefined;
    return {
      items: [],
      page: parsed.data.page ?? 1,
      pageSize: parsed.data.pageSize === 25 ? 25 : parsed.data.pageSize === 100 ? 100 : 50,
      total: 0,
    } satisfies TicketSaleRegister;
  }
  if (method === 'POST') {
    // Read-only searches use POST in the shared client. No mutation path is allowed.
    switch (path) {
      case 'travel/ticketing/sabre/search':
        return {
          items: [],
          nextCursor: null,
          capabilities: {
            configuration: 'disabled',
            missingFields: [],
            connection: null,
            services: [],
          },
        };
      case 'travel/ticketing/refunds/sources/search':
        return [];
      case 'travel/ticketing/cash-customers/search':
      case 'travel/ticketing/cash-customers/phone':
        return { items: [], hasMore: false };
      case 'finance/cheques/search':
      case 'travel/ticketing/refunds/search':
        return { items: [], nextCursor: null, total: 0 };
    }
  }
  if (method !== 'GET') return undefined;
  if (path === 'accounting/service-vouchers') return voucherExample(query.view);
  if (path === 'business/payroll' || path.startsWith('business/payroll/runs/'))
    return payrollScreenData(path, query.tab, localDay('Asia/Dhaka'));
  if (/^travel\/ticketing\/parties\/[\da-f-]+\/advance-drafts$/i.test(path)) return { items: [] };
  if (/^travel\/ticketing\/documents\/[\da-f-]+\/ticket-changes$/i.test(path)) return { items: [] };
  if (/^accounting\/close-reviews\/[\da-f-]+$/i.test(path)) return { review: null };
  if (/^accounting\/bank-reconciliations\/[\da-f-]+$/i.test(path)) return { review: null };
  if (/^travel\/ticketing\/(open-items|supplier-items)\/[\da-f-]+$/i.test(path)) return [];
  const asOf = query.asOf ?? query.date ?? localDay('Asia/Dhaka');
  const meta = {
    companyId: testCompany.id,
    scope: 'company' as const,
    currency,
    asOf,
    from: query.from ?? asOf,
    to: query.to ?? asOf,
    inclusion: 'UI test',
    version: '1',
  };
  const ledger = { baseCurrency: currency, from: meta.from, to: meta.to, ledgerVersion: '1' };
  const page = {
    pagination: { page: 1, limit: 25, total: 0, totalPages: 1 },
    items: [],
    nextCursor: null,
    total: 0,
    hasMore: false,
    offset: 0,
    limit: 25,
    pageSize: 50,
    page: 1,
  };
  switch (path) {
    case 'accounting/ledger/management':
      return {
        ...page,
        ...ledger,
        cashClosing: '0',
        groups: [],
        accountGroupBreakdown: [],
        totals: { received: '0', paid: '0', adjustment: '0' },
      };
    case 'accounting/ledger/trial-balance':
      return {
        ...page,
        ...ledger,
        accountGroupBreakdown: [],
        totals: {
          openingDebit: '0',
          openingCredit: '0',
          periodDebit: '0',
          periodCredit: '0',
          closingDebit: '0',
          closingCredit: '0',
        },
      };
    case 'accounting/ledger/financial-statements': {
      const stmt = {
        from: meta.from,
        to: meta.to,
        positionDate: meta.to,
        hasPositionHistory: false,
        hasCashHistory: false,
        positionDifference: '0',
        cashOpening: '0',
        cashClosing: '0',
        cashDifference: '0',
        cashPositionDifference: '0',
        cashPositionClosing: '0',
        movements: {},
        unclassifiedCount: 0,
        mixedCurrency: false,
        negativeCash: false,
      };
      return {
        ...ledger,
        current: stmt,
        comparative: {
          ...stmt,
          from: query.comparativeFrom ?? meta.from,
          to: query.comparativeTo ?? meta.to,
          positionDate: query.comparativeTo ?? meta.to,
        },
        legalName: testCompany.legalName,
        registrationNumber: null,
        framework: null,
        position: [],
        cashAccounts: [],
        exceptions: [],
      };
    }
    case 'travel/ticketing/cash-customers':
      return { ...page, currency, totals: { amount: '0', received: '0', balance: '0' } };
    case 'travel/ticketing/refunds/options':
      return { receiveAccounts: [], paymentAccounts: [], years: [] };
    case 'travel/ticketing/refunds/rule':
    case 'travel/ticketing/refunds/rule/finance-review':
      return { version: 0, proposal: null };
    case 'accounting/configuration/refund-policy':
      return { currency, version: 0, accounts: [], versions: [], canPrepare: true };
    case 'accounting/journal-workflows/receive-options':
      return { debitAccounts: [], creditAccounts: [], preparers: [] };
    case 'operations/exceptions/summary':
      return {
        open: 0,
        critical: 0,
        assignedToMe: 0,
        overdue: 0,
        awaitingVerification: 0,
        resolvedToday: 0,
        acceptedRiskToday: 0,
        cancelledToday: 0,
        reminders: [],
        detectors: [],
      };
    case 'operations/calendar':
      return {
        ...page,
        assignees: [],
        bills: [],
        financialVersion: '1',
        canLinkBill: true,
        canLinkAccount: true,
      };
    case 'travel/ticketing/sabre/ens/status':
      return { environment: null };
    case 'travel/ticketing/reports/dashboard':
      return {
        ...meta,
        configured: false,
        complete: false,
        missing: [],
        debtAccounts: [],
        branchDebt: [],
        cashBankBalance: '0',
        totalBalance: '0',
        netAfterPayables: '0',
        customerReceivables: '0',
        outstandingPayables: '0',
        cashAccounts: [],
        sales: { count: 0, amount: '0' },
        collections: { count: 0, amount: '0' },
        debtCoverage: { receivable: coverage, payable: coverage },
        reconciliation: { arGl: null, apGl: null, arDifference: null, apDifference: null },
        receivables: [],
        payables: [],
        due: [],
        salesInsights: {
          weekly: period(asOf, 'week'),
          monthly: period(asOf, 'month'),
          yearly: period(asOf, 'year'),
        },
      } satisfies TicketDashboard;
    case 'travel/ticketing/reports/ticket-issuance':
      return { date: asOf, total: 0, branches: [], agents: [], staff: [], airlines: [] };
    case 'accounting/payment-approvals':
      return { active: true, items: [] };
    case 'accounting/payment-approvals/settings':
      return { revision: 0, currency, rules: [], staff: [] };
    case 'accounting/journal-workflows/direct':
      return {
        kinds: [
          'journal',
          'contra',
          'payment',
          'receive',
          'receipt',
          'supplier_payment',
          'hotel',
          'incentive',
          'hotel-invoice',
          'incentive-invoice',
        ],
      };
    case 'accounting/configuration/readiness':
      return { checks: [] };
    case 'integrations/bsp':
    case 'integrations/bsp/settings':
      return {
        config: null,
        receiver: null,
        attempts: [],
        revisions: [],
        version: 0,
        lastAttempt: null,
        lastIntake: null,
      };
    case 'travel/ticketing/lookups':
      return lookups;
    case 'travel/ticketing/receipt-pricing':
      return { version: 0, mode: 'manual', aitBasis: 'off', aitRate: '0' };
    case 'travel/ticketing/commission-tax':
      return { rows: [] };
    case 'travel/ticketing/masters/receipt-options':
      return receiptOptions;
    case 'travel/ticketing/masters':
      return [
        receiptOptions.sources,
        receiptOptions.routes,
        receiptOptions.sectors,
        receiptOptions.carriers,
      ]
        .flat()
        .filter((row) => !query.kind || row.kind === query.kind);
    case 'travel/ticketing/compare/sources':
      return [];
    case 'travel/ticketing/compare':
    case 'travel/ticketing/refunds/compare':
      return { currency, rows: [] };
    default:
      return {
        ...meta,
        ...page,
        rows: [],
        checks: [],
        accounts: [],
        entries: [],
        cashClosing: '0',
      };
  }
}
