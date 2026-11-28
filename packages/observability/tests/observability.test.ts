import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import {
  createEventLoopMonitor,
  createPinoLoggerOptions,
  getCurrentCorrelationId,
  initializeTelemetry,
  LOG_REDACT_CENSOR,
  LOG_REDACT_PATHS,
  runWithCorrelationContext,
  sanitizeOrGenerateCorrelationId,
} from '../src/index';

describe('@erp/observability', () => {
  it('sanitizes inbound correlation IDs and regenerates invalid ones', () => {
    expect(sanitizeOrGenerateCorrelationId('req-2026-abc12345')).toBe('req-2026-abc12345');

    const generated = sanitizeOrGenerateCorrelationId('bad\nheader<script>');
    expect(generated).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it('isolates correlation IDs across concurrent AsyncLocalStorage scopes', async () => {
    const [a, b] = await Promise.all([
      runWithCorrelationContext({ correlationId: 'corr-tenant-a-001' }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return getCurrentCorrelationId();
      }),
      runWithCorrelationContext({ correlationId: 'corr-tenant-b-002' }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return getCurrentCorrelationId();
      }),
    ]);

    expect(a).toBe('corr-tenant-a-001');
    expect(b).toBe('corr-tenant-b-002');
    expect(getCurrentCorrelationId()).toBeUndefined();
  });

  it('redacts top-level and deeply nested auth, banking, passport, payroll, req.body, and Malaysian statutory IDs (MED-05)', () => {
    const chunks: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    });

    const options = createPinoLoggerOptions({
      serviceName: 'test-service',
      environment: 'production',
      level: 'info',
      pretty: false,
    });

    const logger = pino(options, destination);
    logger.info(
      {
        password: 'plain-password',
        passportNumber: 'A12345678',
        bankAccountNumber: '512345678901',
        salary: '9500.00',
        req: {
          body: { rawSecretPayload: 'must-not-leak' },
        },
        payload: {
          employee: {
            statutory: {
              tin: 'IG12345678010',
              epfNumber: 'EPF-99887766',
              socsoNumber: 'SOCSO-445566',
              eisNumber: 'EIS-778899',
              pcbNumber: 'PCB-332211',
            },
          },
        },
        safeField: 'visible-value',
      },
      'Sensitive test payload',
    );

    const output = chunks.join('');
    expect(output).not.toContain('plain-password');
    expect(output).not.toContain('A12345678');
    expect(output).not.toContain('512345678901');
    expect(output).not.toContain('9500.00');
    expect(output).not.toContain('must-not-leak');
    expect(output).not.toContain('IG12345678010');
    expect(output).not.toContain('EPF-99887766');
    expect(output).not.toContain('SOCSO-445566');
    expect(output).not.toContain('EIS-778899');
    expect(output).not.toContain('PCB-332211');
    expect(output).toContain(LOG_REDACT_CENSOR);
    expect(output).toContain('visible-value');
    expect(LOG_REDACT_PATHS).toContain('req.headers.authorization');
    expect(LOG_REDACT_PATHS).toContain('req.body');
  });

  it('captures event loop delay snapshots and stops cleanly (LOW-02)', () => {
    const monitor = createEventLoopMonitor(20);
    const snap = monitor.snapshot();
    expect(typeof snap.p50Ms).toBe('number');
    expect(typeof snap.p95Ms).toBe('number');
    expect(typeof snap.p99Ms).toBe('number');
    expect(typeof snap.maxMs).toBe('number');
    expect(() => {
      monitor.stop();
    }).not.toThrow();
  });

  it('reports telemetry honestly as disabled when OTLP endpoint is unconfigured', async () => {
    const handle = initializeTelemetry({
      serviceName: 'travel-erp-api',
      otlpEndpoint: undefined,
    });

    expect(handle.enabled).toBe(false);
    expect(handle.getHealthCheck().status).toBe('disabled');
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });
});
