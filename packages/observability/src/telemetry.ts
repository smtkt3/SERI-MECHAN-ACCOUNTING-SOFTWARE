import type { DependencyCheckResult } from '@erp/contracts';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';

export interface TelemetryInitOptions {
  readonly serviceName: string;
  readonly otlpEndpoint: string | undefined;
}

export interface TelemetryRuntimeHandle {
  readonly enabled: boolean;
  readonly serviceName: string;
  readonly endpointConfigured: boolean;
  getHealthCheck(): DependencyCheckResult;
  shutdown(): Promise<void>;
}

/**
 * OpenTelemetry instrumentation foundation (ADR-022).
 * Only starts an active OTLP exporter when OTEL_EXPORTER_OTLP_ENDPOINT is explicitly set;
 * otherwise stays cleanly disabled so readiness never misreports unconnected telemetry.
 */
export function initializeTelemetry(options: TelemetryInitOptions): TelemetryRuntimeHandle {
  if (!options.otlpEndpoint) {
    return {
      enabled: false,
      serviceName: options.serviceName,
      endpointConfigured: false,
      getHealthCheck: () => ({
        status: 'disabled',
        required: false,
        detail: 'OTEL_EXPORTER_OTLP_ENDPOINT is not configured; telemetry exporter inactive.',
      }),
      shutdown: () => Promise.resolve(),
    };
  }

  const traceExporter = new OTLPTraceExporter({
    url: options.otlpEndpoint,
  });

  const sdk = new NodeSDK({
    serviceName: options.serviceName,
    traceExporter,
  });

  sdk.start();

  return {
    enabled: true,
    serviceName: options.serviceName,
    endpointConfigured: true,
    getHealthCheck: () => ({
      status: 'up',
      required: false,
      detail: `OpenTelemetry OTLP exporter active for ${options.serviceName}.`,
    }),
    shutdown: async () => {
      await sdk.shutdown();
    },
  };
}
