# REST API Architecture & Contract Standards

> **Transport:** NestJS 12 with Fastify 5 HTTP Adapter (`@nestjs/platform-fastify`).
> **Style:** Resource-oriented, versioned REST JSON API with OpenAPI 3 specification, Zod runtime validation, RFC 9457 Problem Details errors, and precision-preserving decimal-string financial contracts.

---

## 1. Versioning & Routing Conventions

- **Global Prefix & URI Versioning:** All application endpoints are mounted under `/api/v{n}/...` (initial version: `/api/v1/...`).
- **Swagger / OpenAPI:** Served at `/api/docs` (UI) and `/api/docs-json` (OpenAPI JSON specification) in non-production or authorised environments.
- **URL Naming:** Lowercase `kebab-case`, plural nouns for collections:
  ```text
  /api/v1/health/live
  /api/v1/health/ready
  /api/v1/tenants
  /api/v1/companies
  /api/v1/branches
  /api/v1/financial-years
  /api/v1/accounts
  /api/v1/journals
  /api/v1/customers
  /api/v1/airlines
  /api/v1/bsp
  /api/v1/invoices
  /api/v1/receipts
  /api/v1/payments
  /api/v1/banking
  /api/v1/payroll
  /api/v1/assets
  /api/v1/investments
  /api/v1/reports
  /api/v1/audit
  ```
- **Contract Isolation:** Never return raw Prisma model entities directly from controllers. Map explicitly to versioned DTOs / schemas defined in `@erp/contracts`.

---

## 2. HTTP Methods, Status Codes & Idempotency

| Operation                                | HTTP Method | Success Status                                   | Idempotency Requirement                                                                                                                |
| ---------------------------------------- | ----------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Retrieve resource / collection           | `GET`       | `200 OK`                                         | Naturally idempotent; read-only                                                                                                        |
| Create resource / post financial command | `POST`      | `201 Created` (or `202 Accepted` for async jobs) | **Mandatory `Idempotency-Key` header** (UUID/ULID) on all financial write commands (journals, payments, receipts, refunds, wallet ops) |
| Full replacement (rare)                  | `PUT`       | `200 OK`                                         | Idempotent by key                                                                                                                      |
| Partial update (draft/master data only)  | `PATCH`     | `200 OK`                                         | Requires optimistic concurrency version (`If-Match` or `version`) where applicable                                                     |
| Controlled cancellation / soft archive   | `DELETE`    | `200 OK` / `204 No Content`                      | **Never permitted** on posted financial transactions                                                                                   |

---

## 3. RFC 9457 Problem Details Error Standard

Every `4xx` and `5xx` error returns `Content-Type: application/problem+json` matching `@erp/contracts`'s `ProblemDetails` schema:

```json
{
  "type": "https://erp.serimechan.com/problems/validation-error",
  "title": "Validation Failed",
  "status": 422,
  "detail": "One or more request fields failed schema validation.",
  "instance": "/api/v1/journals",
  "correlationId": "019a0e44-7e3a-7b11-8c2d-9f4e2a1b3c5d",
  "timestamp": "2026-11-28T05:00:00.000Z",
  "code": "VALIDATION_ERROR",
  "errors": [
    {
      "field": "lines[0].debit",
      "code": "INVALID_MONETARY_AMOUNT",
      "message": "Must be a valid decimal string with up to 4 decimal places"
    }
  ]
}
```

- **Production Error Hygiene:** Internal `500` errors return a generic safe `detail` and `correlationId`, NEVER stack traces, SQL queries, or internal hostnames.

---

## 4. Financial Data Wire Contracts

- **Money:** Always represented as an object `{ "amount": "1250.50", "currency": "MYR" }` or explicit decimal string (`"1250.50"`), validated with Zod regex `/^-?\d+(?:\.\d{1,4})?$/`. Raw JSON numbers (`1250.5`) are **rejected** for authoritative financial fields!
- **Exchange Rates:** Decimal strings up to 10 decimal places (`/^\d+(?:\.\d{1,10})?$/`), accompanied by `rateDate` (`YYYY-MM-DD`) and `rateSource`.
- **Dates vs Timestamps:**
  - Accounting/document dates: ISO-8601 date string `YYYY-MM-DD`.
  - System timestamps: ISO-8601 UTC string `YYYY-MM-DDTHH:mm:ss.sssZ`.

---

## 5. Pagination, Filtering, Sorting & Correlation

- **Bounded Responses:** Every collection endpoint enforces server-side pagination (`limit` default `25`, maximum `100` for interactive endpoints; async worker export for large datasets).
- **Cursor Pagination Preferred** for high-volume ledgers, journal lines, tickets, and audit logs (`cursor`, `limit`, `hasMore`, `nextCursor`); offset pagination permitted for bounded master-data tables.
- **Explicit Allowlists:** Filtering and sorting fields MUST be validated against an explicit Zod allowlist per endpoint — never pass arbitrary query keys into Prisma `orderBy` or SQL.
- **Correlation IDs:** Accept valid inbound `x-correlation-id` (max 128 safe chars) or generate a UUIDv4/v7; attach to `AsyncLocalStorage`, Pino logs, OpenTelemetry span attributes, Problem Details responses, and `x-correlation-id` response header.

---

## 6. Health Endpoints (Phase 01 Live Contract)

| Endpoint                   | Purpose                                          | Behaviour                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/health/live`  | Process liveness probe (container restart check) | Always returns `200 OK` if Node.js/Fastify event loop is alive; requires **zero** external database/Redis configuration. Reports active HTTP adapter (`fastify`), service name, and uptime.                                                                                                                                                                                                |
| `GET /api/v1/health/ready` | Traffic readiness probe (load balancer check)    | Actively probes mandatory dependencies (`database` via `SELECT 1`) and reports optional dependency status (`redis`, `supabaseAuth`, `supabaseStorage`, `telemetry`). Returns **`503 Service Unavailable`** with `status: "not_ready"` whenever PostgreSQL is unconfigured (`unconfigured`) or unreachable (`down`). Returns `200 OK` ONLY after a verified live PostgreSQL query succeeds. |
