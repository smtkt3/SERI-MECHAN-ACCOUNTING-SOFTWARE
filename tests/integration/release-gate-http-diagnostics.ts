import type { createApiApplication } from '@erp/api';

type ApiApp = Awaited<ReturnType<typeof createApiApplication>>;

interface ErrorHost {
  switchToHttp(): {
    getRequest(): { id: string };
    getResponse(): { statusCode: number };
  };
}

interface IntegrationResponse {
  statusCode: number;
  headers: Record<string, unknown>;
  json(): unknown;
}

function field(value: unknown, name: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, name) : undefined;
}

function safeMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const lastLine = value.trim().split(/\r?\n/u).at(-1)?.trim() ?? '';
  return lastLine
    .replace(/(?:postgres(?:ql)?|https?):\/\/[^\s]+/giu, '[redacted-url]')
    .replace(/\bBearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/\b[\w-]+\.[\w-]+\.[\w-]{10,}\b/gu, '[redacted-token]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, '[redacted-email]')
    .replace(/(["'])[^\n]*?\1/gu, '[redacted-value]')
    .slice(0, 500);
}

function safeCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_]{1,80}$/u.test(value) ? value : undefined;
}

function safeFrames(error: unknown): string[] | undefined {
  if (!(error instanceof Error)) return undefined;
  return error.stack
    ?.split(/\r?\n/u)
    .slice(1, 9)
    .flatMap((frame) => {
      const normalized = frame.replaceAll('\\', '/');
      const location = /(?:\/(?:src|dist)\/|\/node_modules\/)([\w./@-]+:\d+:\d+)/u.exec(
        normalized,
      )?.[1];
      return location ? [location] : [];
    });
}

function errorEvidence(error: unknown) {
  const evidence = [];
  let item = error;
  const seen = new Set<unknown>();
  while (item && typeof item === 'object' && evidence.length < 5 && !seen.has(item)) {
    seen.add(item);
    const meta = field(item, 'meta');
    const adapterCause = field(field(meta, 'driverAdapterError'), 'cause');
    evidence.push({
      name: safeCode(field(item, 'name')),
      code: safeCode(field(item, 'code')),
      driverKind: safeCode(field(item, 'kind')),
      sqlState: safeCode(field(item, 'originalCode')) ?? safeCode(field(meta, 'code')),
      message: safeMessage(field(item, 'message') ?? field(item, 'originalMessage')),
      stack: safeFrames(item),
    });
    item = field(item, 'cause') ?? adapterCause;
  }
  return evidence;
}

function problemDetails(response: IntegrationResponse) {
  let problem: unknown;
  try {
    problem = response.json();
  } catch {
    return undefined;
  }
  return {
    title: safeMessage(field(problem, 'title')),
    code: safeCode(field(problem, 'code')),
    detail: safeMessage(field(problem, 'detail')),
    correlationId: safeMessage(field(problem, 'correlationId')),
  };
}

/**
 * Observe the fixture's installed filter before Nest binds its handler.
 * The original handler still owns every response.
 */
export function captureReleaseGateHttp(app: ApiApp) {
  const failures = new Map<string, ReturnType<typeof errorEvidence>>();
  const config = Reflect.get(app, 'config') as {
    getGlobalFilters(): { catch(exception: unknown, host: ErrorHost): void }[];
  };
  const filter = config
    .getGlobalFilters()
    .find((item) => item.constructor.name === 'GlobalProblemDetailsFilter');
  if (!filter) throw new Error('Release-gate diagnostics could not find the API problem filter');
  const respond = filter.catch.bind(filter);
  filter.catch = (exception, host) => {
    respond(exception, host);
    const http = host.switchToHttp();
    if (http.getResponse().statusCode >= 500) {
      failures.set(http.getRequest().id, errorEvidence(exception));
    }
  };
  return (label: string, responses: readonly IntegrationResponse[]) =>
    JSON.stringify({
      label,
      responses: responses.map((response) => {
        const correlation = response.headers['x-correlation-id'];
        const correlationId = typeof correlation === 'string' ? correlation : undefined;
        return {
          status: response.statusCode,
          correlationId,
          response: response.statusCode >= 400 ? problemDetails(response) : undefined,
          causes: correlationId ? failures.get(correlationId) : undefined,
        };
      }),
    });
}
