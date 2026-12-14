import { ApiError, problem } from './api-error';
import {
  beginSubmissionRequest,
  currentFormSubmission,
  showSubmissionIssues,
} from './form-validation';
import { notifySaved } from './save-feedback';

export { ApiError };

export interface ApiScope {
  tenantId: string;
  companyId?: string;
}
export interface CompanyScope extends ApiScope {
  companyId: string;
}

async function request<T>(
  url: string,
  generation: string,
  options: { method?: string; body?: object; signal?: AbortSignal } = {},
) {
  const form = options.body ? currentFormSubmission() : undefined;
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
    if (form && issue?.errors?.length) {
      const unmatched = showSubmissionIssues(
        form,
        issue.errors.map((entry) => ({
          field: entry.field ?? entry.path,
          message: entry.message,
        })),
      );
      error.fieldIssuesShown = unmatched.length === 0;
    }
    throw error;
  }
  return data as T;
}

async function send<T>(
  url: string,
  generation: string,
  options: { method?: string; body?: object; signal?: AbortSignal } = {},
) {
  const started = performance.now();
  try {
    return await request<T>(url, generation, options);
  } catch (error) {
    if (
      (options.method ?? 'GET') !== 'GET' ||
      options.signal?.aborted ||
      performance.now() - started > 4000 ||
      !(error instanceof ApiError) ||
      ![502, 503, 504].includes(error.status)
    )
      throw error;
    // Retry a transient read once. A write with an uncertain result needs explicit reconciliation.
    return request<T>(url, generation, options);
  }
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
    if (scope.companyId) query.set('company', scope.companyId);
  }
  const method = options?.method ?? 'GET';
  const finish = method !== 'GET' && !options?.signal ? beginSubmissionRequest() : undefined;
  try {
    const result = await send<T>('/api/erp/' + path + '?' + query.toString(), generation, options);
    if (method !== 'GET' && scope?.companyId) {
      notifySaved(path, method, result, generation, scope.companyId);
    }
    return result;
  } finally {
    finish?.();
  }
}

export const session = <T>(generation: string, body?: object, signal?: AbortSignal) =>
  send<T>('/api/session', generation, { ...(body && { method: 'POST', body }), signal });
