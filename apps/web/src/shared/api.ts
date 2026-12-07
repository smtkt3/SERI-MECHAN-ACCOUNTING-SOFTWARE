import { z } from 'zod';

const problem = z.object({
  code: z.string().optional(),
  correlationId: z.string().optional(),
  detail: z.string().optional(),
  errors: z
    .array(
      z.object({
        path: z.union([z.string(), z.array(z.union([z.string(), z.number()]))]).optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});

export interface ApiScope {
  tenantId: string;
  companyId?: string;
}
export interface CompanyScope extends ApiScope {
  companyId: string;
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly correlation?: string,
    readonly issues?: z.output<typeof problem>['errors'],
    readonly detail?: string,
  ) {
    super(code);
  }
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
  const data: unknown = response.status === 204 || response.status === 205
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
    throw new ApiError(
      response.status,
      issue?.code ?? 'REQUEST_FAILED',
      issue?.correlationId ?? response.headers.get('x-correlation-id') ?? undefined,
      issue?.errors,
      issue?.detail,
    );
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

export function erp<T>(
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
  return send<T>('/api/erp/' + path + '?' + query.toString(), generation, options);
}

export const session = <T>(generation: string, body?: object, signal?: AbortSignal) =>
  send<T>('/api/session', generation, { ...(body && { method: 'POST', body }), signal });
