# ADR-022: Structured Pino Logging, Redaction, Unified Correlation and OpenTelemetry Foundation

- **Status:** Accepted (Updated Phase 01B)
- **Date:** 2026-11-28

## Context

End-to-end financial traceability requires correlated JSON logs across HTTP requests, database transactions, and background workers while strictly preventing credential, banking, passenger, and Malaysian statutory PII leakage.

## Decision

1. **Unified Correlation & Request IDs (`MED-05`):** Generate/sanitize `x-correlation-id` directly in `FastifyAdapter({ genReqId })` and propagate `String(request.id)` into `AsyncLocalStorage` and HTTP response headers—so Fastify `req.id`, Pino `correlationId`, Problem Details `correlationId`, and response headers are 100% identical.
2. **Expanded Sensitive Data Redaction (`MED-05`):** Pino `LOG_REDACT_PATHS` redacts auth headers, cookies, `req.body`, passwords, tokens, API/service keys, database URLs, bank/account numbers, card/CVV numbers, passport/NRIC/IC numbers, Malaysian statutory IDs (`tin`, `taxIdentificationNumber`, `epfNumber`, `kwspNumber`, `socsoNumber`, `perkesoNumber`, `eisNumber`, `pcbNumber`, `employeeIdNumber`), and salaries across up to 4 nesting levels.
3. **OpenTelemetry & Event-Loop Monitoring (`LOW-02`):** `@erp/observability` provides opt-in `NodeSDK` initialization (`status: 'disabled'` when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset) and a non-blocking `createEventLoopMonitor()` (`node:perf_hooks` `monitorEventLoopDelay`) ready for HTTP/Fastify/PostgreSQL auto-instrumentations ahead of Staging.
4. **Honest & Sanitized Readiness Probes (`MED-01`):** Distinguish `'configured'` (static env values only) from verified `'up'` (live connectivity probe), return `503` when PostgreSQL is unconfigured/unreachable, and sanitize raw host/port errors externally in staging/production.

## Consequences

- **Positive:** Single traceable correlation ID per request, strong Malaysian PDPA/statutory log hygiene, zero misleading readiness claims, and clean upgrade path to full OTel collector + Sentry ahead of Staging.
- **Trade-offs:** Auto-instrumentations (`@opentelemetry/auto-instrumentations-node`) are deferred until Staging telemetry collector provisioning to keep Phase 01B runtime lean.
