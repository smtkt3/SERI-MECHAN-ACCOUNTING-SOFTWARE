import { ApiError } from '../../src/shared/api-error';
import { workspaceRequest } from '../../src/shared/workspace-request';
import { accessAccount, enter, exitTest, sessionGeneration } from './identity';
import { scenario, testCompany } from './scenario';
import { screenData } from './screen-data';
import { recordsChallenge, recordsRequest } from '../records/actions';
import type { ApiScope } from '../../src/shared/api';
export type { ApiScope, CompanyScope } from '../../src/shared/api';
export { ApiError };
// Generation and company IDs partition the two query caches. The server
// independently checks the session cookie, selected view and operation.
export async function erp<T>(
  generation: string,
  path: string,
  scope?: ApiScope,
  parameters: Record<string, string> = {},
  options?: { method?: string; body?: object; signal?: AbortSignal },
) {
  // Honor cancellation between a query being scheduled and reading its fixture.
  await Promise.resolve();
  options?.signal?.throwIfAborted();
  if (!generation) throw new ApiError(401, 'SESSION_EXPIRED');
  const method = options?.method ?? 'GET';
  if (generation.startsWith('records.')) {
    return workspaceRequest(generation, path, scope?.companyId, options, async () => {
      const result = await recordsRequest(generation, {
        path,
        scope,
        method,
        parameters,
        body: options?.body,
      }).catch(() => {
        options?.signal?.throwIfAborted();
        throw new ApiError(503, 'ERP_UNAVAILABLE');
      });
      options?.signal?.throwIfAborted();
      if (!result.ok) {
        if (result.status === 401) window.dispatchEvent(new Event('erp-session-lost'));
        const issue = 'issue' in result ? result.issue : undefined;
        throw new ApiError(
          result.status,
          result.code,
          issue?.correlationId,
          issue?.errors,
          issue?.detail,
        );
      }
      return result.data as T;
    });
  }
  if (method === 'GET' && !scope && path === 'me') return scenario.profile as T;
  if (method === 'GET' && !scope && path === 'me/companies') return scenario.companies as T;
  if (
    method === 'GET' &&
    path === 'me/permissions' &&
    scope?.tenantId === testCompany.tenantId &&
    scope.companyId === undefined
  )
    return {
      ...scenario.capabilities,
      activeScope: { ...scenario.profile.activeScope, scopeLevel: 'tenant', companyId: null },
    } as T;
  if (scope?.tenantId !== testCompany.tenantId || scope.companyId !== testCompany.id)
    throw new ApiError(403, 'COMPANY_SCOPE_REQUIRED');
  if (method === 'GET' && path === 'me/permissions') return scenario.capabilities as T;
  if (method === 'GET' && path === 'companies/' + testCompany.id)
    return { ...testCompany, timezone: 'Asia/Dhaka' } as T;
  const data = screenData(path, method, parameters, options?.body);
  if (data === undefined)
    throw new ApiError(
      403,
      'BD_UI_TEST_ONLY',
      undefined,
      undefined,
      'UI test only. No changes were sent to the accounting service.',
    );
  return data as T;
}
export async function session<T>(generation: string, body?: object, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!body) return { generation: await sessionGeneration() } as T;
  if (
    'action' in body &&
    [
      'requestRecovery',
      'finishRecovery',
      'securityOverview',
      'logoutEverywhere',
      'changeMyPassword',
      'recover',
    ].includes(String(body.action))
  ) {
    const res = await accessAccount(generation, body);
    if (!res) throw new ApiError(401, 'SESSION_CHANGED');
    if (body.action === 'recover' && 'error' in res)
      throw new ApiError(422, 'PASSWORD_LINK_INVALID');
    return res as T;
  }
  if (
    'action' in body &&
    body.action === 'signin' &&
    'username' in body &&
    'password' in body &&
    typeof body.username === 'string' &&
    typeof body.password === 'string'
  ) {
    if (!(await enter(body.username, body.password))) throw new ApiError(401, 'SIGNIN_FAILED');
    return {} as T;
  }
  if ('action' in body && (body.action === 'logout' || body.action === 'start-client-demo')) {
    if (!(await exitTest(generation, body.action === 'start-client-demo')))
      throw new ApiError(401, 'SESSION_CHANGED');
    return { signedOut: true } as T;
  }
  if (
    generation.startsWith('records.') &&
    'action' in body &&
    ['factors', 'enrol', 'verify'].includes(String(body.action))
  ) {
    const result = await recordsChallenge(generation, body);
    if (!result) throw new ApiError(422, 'AUTHENTICATOR_ACTION_FAILED');
    return result as T;
  }
  throw new ApiError(403, 'BD_UI_TEST_ONLY');
}
