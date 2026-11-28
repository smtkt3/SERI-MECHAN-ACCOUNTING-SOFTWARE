import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export interface RequestCorrelationContext {
  readonly correlationId: string;
  readonly tenantId?: string;
  readonly companyId?: string;
  readonly actorId?: string;
}

const correlationStorage = new AsyncLocalStorage<RequestCorrelationContext>();

const SAFE_CORRELATION_ID_PATTERN = /^[a-zA-Z0-9._:-]{8,128}$/;

export function sanitizeOrGenerateCorrelationId(rawHeaderValue: unknown): string {
  if (typeof rawHeaderValue === 'string') {
    const trimmed = rawHeaderValue.trim();
    if (SAFE_CORRELATION_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

export function runWithCorrelationContext<T>(context: RequestCorrelationContext, fn: () => T): T {
  return correlationStorage.run(context, fn);
}

export function getCorrelationContext(): RequestCorrelationContext | undefined {
  return correlationStorage.getStore();
}

export function getCurrentCorrelationId(): string | undefined {
  return correlationStorage.getStore()?.correlationId;
}
