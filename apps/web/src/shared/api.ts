import { ApiError, problem } from './api-error';
import { withReadRecovery, workspaceRequest } from './workspace-request';

export { ApiError };

export interface ApiScope {
  tenantId: string;
  companyId?: string;
  viewBranch?: string;
}
export interface CompanyScope extends ApiScope {
  companyId: string;
}

async function request<T>(
  url: string,
  generation: string,
  options: { method?: string; body?: object; signal?: AbortSignal } = {},
) {
  const correlationId = crypto.randomUUID();
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method,
      signal: options.signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'x-workspace-session': generation,
        'x-correlation-id': correlationId,
        ...(options.body && { 'Content-Type': 'application/json', 'X-Erp-Action': 'same-origin' }),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError(503, 'ERP_UNAVAILABLE', correlationId);
  }
  const data: unknown =
    response.status === 204 || response.status === 205
      ? null
      : await response.json().catch((error: unknown) => {
          if (options.signal?.aborted) throw error;
          if (response.ok) throw new ApiError(502, 'INVALID_SERVICE_RESPONSE', correlationId);
          return null;
        });
  if (!response.ok) {
    const parsed = problem.safeParse(data);
    const issue = parsed.data;
    if (
      response.status === 401 &&
      ['SESSION_EXPIRED', 'SESSION_CHANGED'].includes(issue?.code ?? '')
    ) {
      window.dispatchEvent(new Event('erp-session-lost'));
    }
    const error = new ApiError(
      response.status,
      issue?.code ?? 'REQUEST_FAILED',
      issue?.correlationId ?? response.headers.get('x-correlation-id') ?? undefined,
      issue?.errors,
      issue?.detail,
    );
    throw error;
  }
  return data as T;
}

export async function erp<T>(
  generation: string,
  path: string,
  scope?: ApiScope,
  parameters: Record<string, string> = {},
  options?: { method?: string; body?: object; signal?: AbortSignal },
) {
  const query = new URLSearchParams(parameters);
  if (scope) {
    query.set('tenant', scope.tenantId);
    if (scope.viewBranch) query.set('viewBranch', scope.viewBranch);
    if (scope.companyId) query.set('company', scope.companyId);
  }
  return workspaceRequest(generation, path, scope?.companyId, options, () =>
    request<T>('/api/erp/' + path + '?' + query.toString(), generation, options),
  );
}

export const session = <T>(generation: string, body?: object, signal?: AbortSignal) =>
  withReadRecovery(body ? 'POST' : 'GET', signal, () =>
    request<T>('/api/session', generation, { ...(body && { method: 'POST', body }), signal }),
  );
