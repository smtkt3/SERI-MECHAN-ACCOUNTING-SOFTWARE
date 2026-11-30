import { z } from 'zod';
import { problem, protectsMutation, requestJson } from '@/shared/server/http';
import { currentSession, isCurrentSession } from '@/shared/server/session';
import { webSettings } from '@/shared/server/settings';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const workflow = 'accounting/journal-workflows';
const ticketing = 'travel/ticketing';
const matches = (prefix: string, suffix = '') =>
  new RegExp('^' + prefix + '/' + uuid + suffix + '$', 'i');
const navigation = new Set(['me', 'me/companies']);
const scopedReads = new Set([
  'me',
  'me/permissions',
  'me/branches',
  'departments',
  'accounting/configuration/readiness',
  'accounting/accounts',
  'accounting/financial-years',
  'accounting/currencies',
  'accounting/dimensions',
  workflow,
  'accounting/ledger/journals',
  'accounting/ledger/account',
  'accounting/ledger/trial-balance',
  ticketing + '/lookups',
  ticketing + '/masters',
  ticketing + '/documents',
  ticketing + '/reports/dashboard',
  ticketing + '/reports/receivables',
  ticketing + '/reports/payables',
]);
const canRead = (path: string) =>
  scopedReads.has(path) ||
  matches(workflow, '(?:/(?:history|approval-context))?').test(path) ||
  matches(workflow, '/revisions/[1-9][0-9]{0,9}').test(path) ||
  matches(workflow, '/reviews/' + uuid).test(path) ||
  matches('accounting/ledger/journals').test(path) ||
  matches('companies').test(path) ||
  matches(ticketing + '/documents').test(path) ||
  matches(ticketing + '/operations').test(path) ||
  matches(ticketing + '/masters/operations').test(path) ||
  matches(ticketing + '/open-items').test(path) ||
  matches(ticketing + '/statements').test(path);

const canPost = (path: string) =>
  path === workflow ||
  path === workflow + '/reversals' ||
  matches(workflow, '/(?:submit|review|approve|reject|withdraw|cancel|post|reconcile)').test(
    path,
  ) ||
  path === ticketing + '/documents' ||
  path === ticketing + '/parties' ||
  path === ticketing + '/masters' ||
  matches(ticketing + '/documents', '/(?:check|submit|approve|post|cancel)').test(path) ||
  matches(ticketing + '/parties', '/disable').test(path);
const canPatch = (path: string) =>
  matches(workflow, '/(?:draft|reversal-draft)').test(path) ||
  matches(ticketing + '/documents').test(path) ||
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
  'type',
  'isPostingAccount',
  'kind',
]);
const scopeSchema = z.uuid();

async function forward(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join('/');
  const source = new URL(request.url);
  const tenant = source.searchParams.get('tenant');
  const company = source.searchParams.get('company');
  const scoped = tenant !== null || company !== null;
  const read = request.method === 'GET';
  if (
    read
      ? !(scoped ? canRead(path) : navigation.has(path))
      : !(scoped && (request.method === 'POST' ? canPost(path) : canPatch(path)))
  ) {
    return problem(404, 'OPERATION_UNAVAILABLE');
  }
  if (
    scoped &&
    (!scopeSchema.safeParse(tenant).success || !scopeSchema.safeParse(company).success)
  ) {
    return problem(403, 'COMPANY_SCOPE_REQUIRED');
  }
  if (!read && !protectsMutation(request)) return problem(403, 'REQUEST_ORIGIN_DENIED');
  try {
    const session = await currentSession();
    if (!session) return problem(401, 'SESSION_EXPIRED');
    if (request.headers.get('x-workspace-session') !== session.generation)
      return problem(401, 'SESSION_CHANGED');
    const destination = new URL('/api/v1/' + path, webSettings().api);
    for (const [key, value] of source.searchParams) {
      if (key === 'tenant' || key === 'company') continue;
      if (
        !read ||
        !queryKeys.has(key) ||
        destination.searchParams.has(key) ||
        value.length > 4096
      ) {
        return problem(400, 'INVALID_QUERY');
      }
      destination.searchParams.set(key, value);
    }
    const headers = new Headers({
      authorization: 'Bearer ' + session.token,
      accept: 'application/json, application/problem+json',
    });
    if (tenant && company) {
      headers.set('x-tenant-id', tenant);
      headers.set('x-company-id', company);
    }
    let body: string | undefined;
    if (!read) {
      const payload = await requestJson(request);
      if (!payload) return problem(400, 'VALIDATION_ERROR');
      headers.set('content-type', 'application/json');
      body = JSON.stringify(payload);
    }
    if (!isCurrentSession(session)) return problem(401, 'SESSION_EXPIRED');
    const upstream = await fetch(destination, {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(23000),
    });
    if (!isCurrentSession(session)) {
      await upstream.body?.cancel();
      return problem(401, 'SESSION_EXPIRED');
    }
    if (upstream.status >= 300 && upstream.status < 400)
      return problem(502, 'UNEXPECTED_UPSTREAM_RESPONSE');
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
  } catch {
    return problem(503, 'ERP_UNAVAILABLE');
  }
}

export { forward as GET, forward as POST, forward as PATCH };
