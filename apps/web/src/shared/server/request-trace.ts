import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import pino from 'pino';

const log = pino({ name: 'workspace-bff' });
const trace = new AsyncLocalStorage<{ id: string; started: number; operation: string }>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function requestId() {
  return trace.getStore()?.id;
}
export function traceOperation(operation: string) {
  const record = trace.getStore();
  if (record) record.operation = operation;
}
export class AuthDependencyFailure extends Error {
  constructor(
    readonly stage: 'password' | 'user' | 'refresh' | 'capacity' | 'sessions',
    readonly providerStatus?: number,
    readonly rechecked = false,
  ) {
    super('Authentication service unavailable');
  }
}
const transportErrorCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

function transportErrorCode(error: unknown) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && transportErrorCodes.has(code) ? code : undefined;
}

export function recordFailure(status: number, code: string, error?: unknown) {
  const record = trace.getStore();
  if (!record) return;
  const cause = error instanceof Error ? error.cause : undefined;
  const networkCode = transportErrorCode(cause) ?? transportErrorCode(error);
  log.warn(
    {
      event: 'workspace.request.failed',
      operation: record.operation,
      correlationId: record.id,
      status,
      code,
      elapsedMs: Math.round(performance.now() - record.started),
      attempt: error instanceof AuthDependencyFailure && error.rechecked ? 2 : 1,
      networkCode,
      deadlineExceeded:
        error instanceof DOMException && error.name === 'TimeoutError' ? true : undefined,
      authStage: error instanceof AuthDependencyFailure ? error.stage : undefined,
      providerStatus: error instanceof AuthDependencyFailure ? error.providerStatus : undefined,
      build:
        process.env.NEXT_DEPLOYMENT_ID && /^[a-f0-9]{7,64}$/i.test(process.env.NEXT_DEPLOYMENT_ID)
          ? process.env.NEXT_DEPLOYMENT_ID
          : undefined,
    },
    'Workspace request failed',
  );
}
export function traceServerAction<T>(operation: string, run: () => Promise<T>) {
  return trace.run({ id: randomUUID(), started: performance.now(), operation }, run);
}

export function traced<T extends unknown[]>(
  operation: string,
  handler: (request: Request, ...args: T) => Promise<Response>,
) {
  return (request: Request, ...args: T) => {
    const incoming = request.headers.get('x-correlation-id');
    const id = incoming && uuid.test(incoming) ? incoming : randomUUID();
    return trace.run({ id, started: performance.now(), operation }, async () => {
      const response = await handler(request, ...args);
      response.headers.set('x-correlation-id', id);
      response.headers.set('cache-control', 'private, no-store');
      return response;
    });
  };
}
