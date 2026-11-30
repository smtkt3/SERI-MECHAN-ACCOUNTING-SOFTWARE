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

export interface CompanyScope {
  tenantId: string;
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

async function send<T>(
  url: string,
  generation: string,
  options: { method?: string; body?: object; signal?: AbortSignal } = {},
) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method,
      signal: options.signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'x-workspace-session': generation,
        ...(options.body && { 'Content-Type': 'application/json', 'X-Erp-Action': 'same-origin' }),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError(503, 'ERP_UNAVAILABLE');
  }
  const data: unknown = await response.json().catch(() => null);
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

export function erp<T>(
  generation: string,
  path: string,
  scope?: CompanyScope,
  parameters: Record<string, string> = {},
  options?: { method?: string; body?: object; signal?: AbortSignal },
) {
  const query = new URLSearchParams(parameters);
  if (scope) {
    query.set('tenant', scope.tenantId);
    query.set('company', scope.companyId);
  }
  return send<T>('/api/erp/' + path + '?' + query.toString(), generation, options);
}

export const session = <T>(generation: string, body?: object, signal?: AbortSignal) =>
  send<T>('/api/session', generation, { ...(body && { method: 'POST', body }), signal });
