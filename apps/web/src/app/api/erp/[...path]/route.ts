import { localHistory, verifiedHistory } from '@/shared/server/seri-history';
import { infer } from '@/shared/server/seri-qwen';
import { localMail } from '@/shared/server/local-mail';
import { hasAssistantAccess } from '@/shared/server/seri-grant';
import { usernameFor } from '@/shared/server/staff-login';
import { workspaceFetch } from '@/shared/server/local-read-limit';
import { z } from 'zod';
import {
  AgentAdvanceQuerySchema,
  assetRegisterQuerySchema,
  BankReviewQuerySchema,
} from '@erp/contracts';
import { problem, protectsMutation, requestJson } from '@/shared/server/http';
import { currentSession, isCurrentSession } from '@/shared/server/session';
import { webSettings } from '@/shared/server/settings';

import {
  AuthDependencyFailure,
  recordFailure,
  requestId,
  traced,
  traceOperation,
} from '@/shared/server/request-trace';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const workflow = 'accounting/journal-workflows';
const paymentApprovals = 'accounting/payment-approvals';
const payroll = 'business/payroll';
const services = 'accounting/service-vouchers';
const ticketing = 'travel/ticketing';
const ticketIssuance = ticketing + '/reports/ticket-issuance';
const sabre = ticketing + '/sabre';
const refunds = ticketing + '/refunds';
const cheques = 'finance/cheques';
const accounts = 'accounting/accounts';
const years = 'accounting/financial-years';
const assets = 'assets/register';
const calendar = 'operations/calendar';
const calendarAccounts = calendar + '/accounts';
const calendarVersion = calendar + '/version';
const assetQueryKeys = new Set(Object.keys(assetRegisterQuerySchema.shape));
const workspaceEvents = 'workspace-events';
const operationsExceptions = 'operations/exceptions';
const exceptionExport = operationsExceptions + '/export';
const exceptionQueryKeys = new Set([
  'grouped',
  'cluster',
  'repeating',
  'rule',
  'waiting',
  'view',
  'search',
  'category',
  'severity',
  'overdue',
  'openOnly',
  'resolvedToday',
  'closedToday',
  'disposition',
  'sort',
  'direction',
  'page',
  'pageSize',
]);
const portalSettings = 'integrations/portal-settings';
const matches = (prefix: string, suffix = '') =>
  new RegExp('^' + prefix + '/' + uuid + suffix + '$', 'i');
const advanceDrafts = matches(ticketing + '/parties', '/advance-drafts');
const advanceQueryKeys = new Set(Object.keys(AgentAdvanceQuerySchema.shape));
const bankReview = matches('accounting/bank-reconciliations');
const bankReviewQueryKeys = new Set(Object.keys(BankReviewQuerySchema.shape));
const receiptExchangeRates = 'accounting/exchange-rates/receipt';
const navigation = new Set(['me', 'me/companies']);
const scopedReads = new Set([
  'operations/diagnostics',
  'me',
  'me/permissions',
  'workspace/usage',
  'me/branches',
  'departments',
  'accounting/configuration/readiness',
  'accounting/configuration/refund-policy',
  accounts,
  accounts + '/groups',
  accounts + '/tree',
  'accounting/financial-years',
  assets,
  calendar,
  calendarAccounts,
  'business/expenses',
  'business/controls/daily-cash',
  'business/controls/collections',
  'business/controls/fixed-assets',
  'business/controls/profit-leakage',
  calendarVersion,
  workspaceEvents,
  operationsExceptions,
  operationsExceptions + '/summary',
  operationsExceptions + '/policy',
  exceptionExport,
  'users',
  'users/section-history',
  'users/branch-access',
  'roles',
  'permissions',
  'invitations',
  'security-audit-events',
  'accounting/control-accounts',
  'accounting/posting-configuration',
  'accounting/exchange-rates',
  receiptExchangeRates,
  'accounting/currencies',
  'accounting/dimensions',
  workflow,
  workflow + '/contra-accounts',
  workflow + '/direct',
  workflow + '/receive-register',
  workflow + '/receive-options',
  'accounting/ledger/journals',
  'accounting/ledger/journals/search',
  'accounting/ledger/account',
  'accounting/ledger/trial-balance',
  'accounting/ledger/management',
  'accounting/ledger/financial-statements',
  ticketing + '/party-transfers',
  ticketing + '/credits',
  ticketing + '/cards',
  ticketing + '/cards/options',
  ticketing + '/cards/settings',
  ticketing + '/receipt-controls',
  ticketing + '/lookups',
  ticketing + '/collection-sources',
  ticketing + '/masters',
  ticketing + '/masters/receipt-options',
  ticketing + '/masters/routine',
  ticketing + '/documents',
  ticketing + '/vouchers',
  ticketing + '/compare',
  ticketing + '/compare/sources',
  ticketing + '/reports/dashboard',
  ticketIssuance,
  ticketing + '/reports/receivables',
  ticketing + '/reports/payables',
  ticketing + '/cash-customers',
  ticketing + '/report-defaults',
  ticketing + '/receipt-pricing',
  ticketing + '/receipt-permissions',
  ticketing + '/receipt-losses',
  ticketing + '/commission-tax',
  sabre + '/ens/status',
  sabre + '/configuration',
  portalSettings,
  portalSettings + '/branding',
  'integrations/bsp',
  'integrations/bsp/settings',
  ticketing + '/iur',
  refunds + '/options',
  refunds + '/rule',
  refunds + '/rule/finance-review',
  refunds + '/compare',
]);
const canRead = (path: string) =>
  scopedReads.has(path) ||
  path === payroll ||
  path === services ||
  matches(payroll + '/runs').test(path) ||
  path === paymentApprovals ||
  path === paymentApprovals + '/settings' ||
  matches(paymentApprovals).test(path) ||
  matches('accounting/bank-reconciliations', '(?:/ledger)?').test(path) ||
  matches('accounting/close-reviews').test(path) ||
  matches(operationsExceptions).test(path) ||
  matches('integrations/bsp/revisions', '(?:/raw)?').test(path) ||
  matches(workflow, '(?:/(?:history|approval-context))?').test(path) ||
  matches(workflow, '/revisions/[1-9][0-9]{0,9}').test(path) ||
  matches(workflow, '/reviews/' + uuid).test(path) ||
  matches('accounting/ledger/journals').test(path) ||
  matches('companies').test(path) ||
  matches(ticketing + '/documents').test(path) ||
  matches(ticketing + '/documents', '/ticket-changes').test(path) ||
  advanceDrafts.test(path) ||
  matches(ticketing + '/vouchers').test(path) ||
  matches(ticketing + '/iur').test(path) ||
  matches(refunds).test(path) ||
  matches(refunds + '/sources').test(path) ||
  matches(refunds + '/operations').test(path) ||
  matches(sabre, '(?:/diagnostic)?').test(path) ||
  matches(ticketing + '/operations').test(path) ||
  matches(ticketing + '/cards/operations').test(path) ||
  matches(ticketing + '/masters/operations').test(path) ||
  matches(ticketing + '/masters/routine/operations').test(path) ||
  matches(ticketing + '/masters/routine/parties', '/profile').test(path) ||
  matches(ticketing + '/parties', '/profile').test(path) ||
  matches(years, '/periods').test(path) ||
  matches(assets + '/operations').test(path) ||
  matches('users', '/company-access').test(path) ||
  matches('users', '/sections').test(path) ||
  matches(ticketing + '/collection-sources').test(path) ||
  matches(ticketing + '/supplier-items').test(path) ||
  matches(ticketing + '/open-items').test(path) ||
  matches(ticketing + '/statements').test(path) ||
  matches(ticketing + '/cash-customers').test(path);

const canPost = (path: string) =>
  [
    payroll + '/settings',
    payroll + '/advances',
    payroll + '/attendance',
    payroll + '/preview',
    payroll + '/settings/approve',
    payroll + '/employees',
    payroll + '/runs',
  ].includes(path) ||
  matches(payroll + '/runs', '/(?:review|release)').test(path) ||
  matches(payroll + '/advances', '/(?:review|release)').test(path) ||
  path === paymentApprovals + '/settings' ||
  matches(paymentApprovals, '/decision').test(path) ||
  [services + '/template', services + '/invoice', services + '/activity'].includes(path) ||
  path === paymentApprovals + '/invoices' ||
  bankReview.test(path) ||
  advanceDrafts.test(path) ||
  matches(ticketing + '/documents', '/ticket-changes').test(path) ||
  matches(ticketing + '/vouchers', '/myinvois-sandbox-status').test(path) ||
  matches('accounting/close-reviews', '(?:/approve)?').test(path) ||
  path === 'accounting/configuration/refund-policy/submit' ||
  path === 'accounting/configuration/refund-policy/approve' ||
  path === 'accounting/configuration/refund-policy/officer-approval' ||
  ['integrations/bsp/review', 'integrations/bsp/manual', 'integrations/bsp/retry'].includes(path) ||
  path === workflow ||
  path === workflow + '/direct' ||
  path === accounts ||
  path === accounts + '/groups' ||
  path === years ||
  path === assets ||
  path === calendar ||
  path === 'business/expenses' ||
  path === 'business/controls/daily-cash' ||
  path === 'business/controls/collections' ||
  path === 'business/controls/fixed-assets' ||
  path === 'business/controls/profit-leakage' ||
  path === 'business/expenses/file' ||
  path === 'operations/chat' ||
  path === workspaceEvents ||
  path === operationsExceptions + '/scan' ||
  matches('users', '/password-reset').test(path) ||
  matches('users', '/sections').test(path) ||
  path === 'users/branch-access' ||
  path === 'branches' ||
  matches('branches', '/deactivate').test(path) ||
  path === 'invitations' ||
  path === 'role-assignments' ||
  matches('invitations', '/cancel').test(path) ||
  matches('role-assignments', '/revoke').test(path) ||
  matches(years, '/generate-periods').test(path) ||
  path === 'accounting/exchange-rates' ||
  path === receiptExchangeRates ||
  matches('accounting/exchange-rates', '/approve').test(path) ||
  path === cheques ||
  path === cheques + '/search' ||
  path === workflow + '/reversals' ||
  matches(workflow, '/(?:submit|review|approve|reject|withdraw|cancel|post|reconcile)').test(
    path,
  ) ||
  path === ticketing + '/documents' ||
  path === ticketing + '/vouchers' ||
  path === ticketing + '/parties' ||
  path === ticketing + '/masters' ||
  path === ticketing + '/receipt-pricing' ||
  path === ticketing + '/receipt-permissions' ||
  path === ticketing + '/receipt-losses' ||
  path === ticketing + '/masters/routine' ||
  path === ticketing + '/masters/routine/parties' ||
  path === ticketing + '/receiving-accounts' ||
  path === ticketing + '/party-transfers' ||
  path === ticketing + '/credits' ||
  path === ticketing + '/cards' ||
  path === ticketing + '/receipt-controls' ||
  path === ticketing + '/sales-register' ||
  path === ticketing + '/cash-customers/phone' ||
  path === ticketing + '/cash-customers/search' ||
  path === refunds ||
  path === refunds + '/search' ||
  path === refunds + '/sources/search' ||
  matches(refunds, '/(?:discard|submit|approve|post|withdraw)').test(path) ||
  matches(ticketing + '/iur', '/draft').test(path) ||
  path === sabre + '/search' ||
  path === sabre + '/retrieve' ||
  matches(sabre, '/(?:draft|link)').test(path) ||
  matches(ticketing + '/documents', '/(?:check|submit|approve|post|cancel|withdraw)').test(path) ||
  matches(accounts, '/deactivate').test(path) ||
  matches(ticketing + '/parties', '/disable').test(path);
const canPatch = (path: string) =>
  matches('branches').test(path) ||
  path === 'workspace-authenticator' ||
  path === portalSettings + '/branding' ||
  path === portalSettings ||
  path === 'integrations/bsp/settings' ||
  path === 'accounting/control-accounts' ||
  path === 'accounting/posting-configuration' ||
  matches(accounts).test(path) ||
  matches(years).test(path) ||
  matches(workspaceEvents).test(path) ||
  matches(operationsExceptions).test(path) ||
  path === operationsExceptions + '/policy' ||
  path === ticketing + '/masters' ||
  matches(workflow, '/(?:draft|reversal-draft)').test(path) ||
  matches(ticketing + '/documents').test(path) ||
  path === refunds + '/rule' ||
  matches(refunds).test(path) ||
  matches(ticketing + '/parties').test(path);
const queryKeys = new Set([
  'from',
  'asOf',
  'to',
  'cursor',
  'limit',
  'page',
  'pageSize',
  'accountId',
  'status',
  'search',
  'source',
  'type',
  'isPostingAccount',
  'isControlAccount',
  'classification',
  'reportingSubcategory',
  'includeInactive',
  'supplierDirectory',
  'after',
  'linked',
  'action',
  'outcome',
  'kind',
  'voucherKind',
  'receiveTo',
  'creditAccount',
  'preparer',
  'cancelled',
  'sectorId',
  'carrierId',
  'view',
  'grouped',
  'subgroup',
  'receipt',
  'dueOnly',
  'sourceCurrencyCode',
  'targetCurrencyCode',
]);
const accountQueryKeys = new Set([...queryKeys, 'subgroupId']);
const exchangeRateQueryKeys = new Set([
  'page',
  'limit',
  'sourceCurrencyCode',
  'targetCurrencyCode',
  'status',
  'rateType',
  'fromDate',
  'toDate',
]);
const scopeSchema = z.uuid();

async function forward(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join('/');
  const source = new URL(request.url);
  const tenant = source.searchParams.get('tenant');
  const company = source.searchParams.get('company');
  const branch = source.searchParams.get('viewBranch');
  if (
    branch !== null &&
    (!company ||
      !scopeSchema.safeParse(branch).success ||
      source.searchParams.getAll('viewBranch').length !== 1)
  )
    return problem(403, 'BRANCH_ACCESS_DENIED');
  const scoped = tenant !== null || company !== null;
  const read = request.method === 'GET';
  const tenantRoleOperation =
    company === null &&
    (read
      ? path === 'me/permissions'
      : (request.method === 'POST' && path === 'roles') ||
        (request.method === 'PATCH' && matches('roles').test(path)));
  const mutation =
    request.method === 'POST'
      ? path === 'local/seri' || path === 'local/history' || path === 'local/mail' || canPost(path)
      : request.method === 'PATCH'
        ? canPatch(path)
        : request.method === 'PUT' && path === 'accounting/currencies';
  if (
    read
      ? !(scoped ? canRead(path) : navigation.has(path))
      : !(scoped && (mutation || tenantRoleOperation))
  ) {
    return problem(404, 'OPERATION_UNAVAILABLE');
  }
  if (
    scoped &&
    (!scopeSchema.safeParse(tenant).success ||
      (!tenantRoleOperation && !scopeSchema.safeParse(company).success))
  ) {
    return problem(403, 'COMPANY_SCOPE_REQUIRED');
  }
  if (!read && !protectsMutation(request)) return problem(403, 'REQUEST_ORIGIN_DENIED');
  try {
    traceOperation('erp.session');
    const session = await currentSession();
    if (request.signal.aborted) return problem(499, 'REQUEST_CANCELLED');
    if (!session) return problem(401, 'SESSION_EXPIRED');
    if (request.headers.get('x-workspace-session') !== session.generation)
      return problem(401, 'SESSION_CHANGED');
    const settings = webSettings();
    const binding = settings.privateScope;
    if (
      binding &&
      scoped &&
      (tenant !== binding.tenantId ||
        company !== binding.companyId ||
        source.searchParams.getAll('tenant').length !== 1 ||
        source.searchParams.getAll('company').length !== 1)
    )
      return problem(403, 'COMPANY_SCOPE_REQUIRED');
    const destination = new URL('/api/v1/' + path, settings.api);
    const permittedQuery =
      path === 'business/controls/collections'
        ? new Set([...queryKeys, 'agent', 'activity', 'page', 'supplier', 'customer', 'sourcing'])
        : path === workflow
          ? new Set([...queryKeys, 'paymentSearch'])
          : path === ticketing + '/receipt-losses'
            ? new Set(['from', 'to', 'page'])
            : path === ticketing + '/receipt-permissions'
              ? new Set(['userId'])
              : path === ticketing + '/receipt-controls'
                ? new Set(['from', 'to', 'branchId', 'staff', 'saleId', 'before'])
                : path === 'accounting/ledger/financial-statements'
                  ? new Set(['from', 'to', 'compareTo', 'detail', 'line', 'period', 'page'])
                  : path === services
                    ? new Set([
                        'view',
                        'templateId',
                        'documentId',
                        'search',
                        'from',
                        'to',
                        'cursor',
                      ])
                    : path === portalSettings + '/branding'
                      ? new Set(['journalId', 'journalNumber', 'voucherId', 'document'])
                      : path === payroll
                        ? new Set(['tab', 'period'])
                        : path === calendar
                          ? new Set(['from', 'to', 'focus', 'billSearch', 'billFocus'])
                          : path === calendarAccounts
                            ? new Set(['search', 'selected'])
                            : path === calendarVersion
                              ? new Set<string>()
                              : path === ticketIssuance
                                ? new Set(['date', 'branch', 'bookingType'])
                                : path === operationsExceptions || path === exceptionExport
                                  ? exceptionQueryKeys
                                  : path === receiptExchangeRates
                                    ? new Set([
                                        'sourceCurrencyCode',
                                        'targetCurrencyCode',
                                        'toDate',
                                        'page',
                                        'limit',
                                      ])
                                    : path === 'accounting/exchange-rates'
                                      ? exchangeRateQueryKeys
                                      : path === assets
                                        ? assetQueryKeys
                                        : advanceDrafts.test(path)
                                          ? advanceQueryKeys
                                          : bankReview.test(path)
                                            ? bankReviewQueryKeys
                                            : path === accounts
                                              ? accountQueryKeys
                                              : queryKeys;
    for (const [key, value] of source.searchParams) {
      if (key === 'tenant' || key === 'company' || key === 'viewBranch') continue;
      if (
        !read ||
        !permittedQuery.has(key) ||
        destination.searchParams.has(key) ||
        value.length > 4096
      ) {
        return problem(400, 'INVALID_QUERY');
      }
      destination.searchParams.set(key, value);
    }
    const correlationId = requestId();
    if (!correlationId) throw new Error('Missing workspace request context');
    const headers = new Headers({
      'x-correlation-id': correlationId,
      authorization: 'Bearer ' + session.token,
      accept: 'application/json, application/problem+json',
    });
    if (binding) {
      headers.set('x-tenant-id', binding.tenantId);
      headers.set('x-company-id', binding.companyId);
    }
    if (tenant) headers.set('x-tenant-id', tenant);
    if (branch) headers.set('x-workspace-branch', branch);
    if (company) headers.set('x-company-id', company);
    let body: string | undefined;
    if (!read) {
      const payload = await requestJson(request);
      if (!payload) return problem(400, 'VALIDATION_ERROR');
      headers.set('content-type', 'application/json');
      body = JSON.stringify(payload);
    }
    if (!(await isCurrentSession(session))) return problem(401, 'SESSION_EXPIRED');
    if (path === 'local/seri' || path === 'local/history' || path === 'local/mail') {
      if (!body || !settings.synthetic || settings.app !== 'https://127.0.0.1:4866')
        return problem(404, 'OPERATION_UNAVAILABLE');
      const grant = await fetch(new URL('/api/v1/me/permissions', settings.api), {
        headers,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(6500)]),
      });
      const effective: unknown = grant.ok ? await grant.json() : null;
      if (path === 'local/mail') {
        if (!grant.ok || !(await isCurrentSession(session)))
          return problem(403, 'REPORT_ACCESS_REQUIRED');
        const value = await localMail('MY', session.entry.subject, effective, JSON.parse(body));
        if (!(await isCurrentSession(session))) return problem(401, 'SESSION_EXPIRED');
        return Response.json(value, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (!hasAssistantAccess(effective)) return problem(403, 'REPORT_ACCESS_REQUIRED');
      if (path === 'local/history') {
        if (!(await isCurrentSession(session))) return problem(401, 'SESSION_EXPIRED');
        const result = await localHistory(
          'MY',
          verifiedHistory(session.entry.subject, effective),
          JSON.parse(body),
        );
        if (!(await isCurrentSession(session))) return problem(401, 'SESSION_EXPIRED');
        return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      const result = await infer(JSON.parse(body), 'MY', request.signal);
      if (!(await isCurrentSession(session))) return problem(401, 'SESSION_EXPIRED');
      return Response.json({ result }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    traceOperation('erp.' + request.method + '.' + path.replaceAll(new RegExp(uuid, 'gi'), ':id'));
    const upstream = await workspaceFetch(
      destination,
      {
        method: request.method,
        headers,
        body,
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(23000)]),
      },
      settings.synthetic,
      () => isCurrentSession(session),
    );
    if (!(await isCurrentSession(session))) {
      await upstream.body?.cancel();
      return problem(401, 'SESSION_EXPIRED');
    }
    if (upstream.status >= 400) recordFailure(upstream.status, 'UPSTREAM_HTTP_ERROR');
    if (upstream.status >= 300 && upstream.status < 400)
      return problem(502, 'UNEXPECTED_UPSTREAM_RESPONSE');
    if (read && path === 'users' && upstream.ok) {
      const result = (await upstream.json()) as { items: { primaryEmail: string | null }[] };
      return Response.json(
        {
          ...result,
          items: result.items.map((user) => ({
            ...user,
            username: usernameFor(user.primaryEmail),
          })),
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
        'Cache-Control': 'private, no-store',
        ...(upstream.headers.has('x-correlation-id') && {
          'X-Correlation-Id': upstream.headers.get('x-correlation-id') ?? '',
        }),
      },
    });
  } catch (error) {
    if (request.signal.aborted) return problem(499, 'REQUEST_CANCELLED');
    if (error instanceof AuthDependencyFailure && error.providerStatus === 429)
      return problem(429, 'RATE_LIMITED', error);
    if (error instanceof AuthDependencyFailure) return problem(503, 'AUTH_UNAVAILABLE', error);
    return problem(503, 'ERP_UNAVAILABLE', error);
  }
}

const handler = traced('erp', forward);
export { handler as GET, handler as POST, handler as PATCH, handler as PUT };
