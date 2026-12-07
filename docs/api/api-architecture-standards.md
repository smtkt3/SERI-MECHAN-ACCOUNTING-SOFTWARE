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

---

## 7. Phase 03 Identity, Organisation, RBAC & Security Audit API Contract Matrix

All endpoints below are **deny-by-default authenticated** via Bearer JWT (`ES256`/`RS256` JWKS). Only `/api/v1/health/live` and `/api/v1/health/ready` are `@Public()`. Scope headers (`x-tenant-id`, `x-company-id`, `x-branch-id`) are strictly validated against PostgreSQL memberships.

| Method & Path                              | Permission Required           | Min Scope          | MFA (`aal2`) | Pagination / Concurrency | Audit Action                                    |
| ------------------------------------------ | ----------------------------- | ------------------ | ------------ | ------------------------ | ----------------------------------------------- |
| `GET /api/v1/me`                           | `@AllowUnscopedAuth()`        | Authenticated User | No           | —                        | —                                               |
| `GET /api/v1/me/tenants`                   | `@AllowUnscopedAuth()`        | Authenticated User | No           | Bounded list             | —                                               |
| `GET /api/v1/me/companies`                 | `@AllowUnscopedAuth()`        | Authenticated User | No           | Bounded list             | —                                               |
| `GET /api/v1/me/branches`                  | `@AllowUnscopedAuth()`        | Authenticated User | No           | Bounded list             | —                                               |
| `GET /api/v1/me/permissions`               | `@AllowUnscopedAuth()`        | Authenticated User | No           | —                        | —                                               |
| `GET /api/v1/tenants`                      | `platform.tenant.read`        | Active tenant      | No           | Bounded list             | —                                               |
| `GET /api/v1/tenants/current`              | `platform.tenant.read`        | Active tenant      | No           | —                        | —                                               |
| `GET /api/v1/companies`                    | `platform.company.read`       | `company`          | No           | Offset (`page`/`limit`)  | —                                               |
| `POST /api/v1/companies`                   | `platform.company.create`     | `tenant`           | **Yes**      | Unique `(tenant, code)`  | `company.created` (atomic)                      |
| `GET /api/v1/companies/:id`                | `platform.company.read`       | `company`          | No           | `404` cross-tenant safe  | —                                               |
| `PATCH /api/v1/companies/:id`              | `platform.company.update`     | `company`          | No           | Optimistic `version`     | `company.updated` (atomic)                      |
| `POST /api/v1/companies/:id/deactivate`    | `platform.company.deactivate` | `tenant`           | **Yes**      | Optimistic `version`     | `company.deactivated` (atomic, reason required) |
| `GET /api/v1/branches`                     | `platform.branch.read`        | `branch`           | No           | Offset (`page`/`limit`)  | —                                               |
| `POST /api/v1/branches`                    | `platform.branch.create`      | `company`          | No           | Unique `(company, code)` | `branch.created` (atomic)                       |
| `GET /api/v1/branches/:id`                 | `platform.branch.read`        | `branch`           | No           | `404` cross-scope safe   | —                                               |
| `PATCH /api/v1/branches/:id`               | `platform.branch.update`      | `branch`           | No           | Optimistic `version`     | `branch.updated` (atomic)                       |
| `POST /api/v1/branches/:id/deactivate`     | `platform.branch.deactivate`  | `company`          | **Yes**      | Optimistic `version`     | `branch.deactivated` (atomic, reason required)  |
| `GET /api/v1/departments`                  | `platform.department.read`    | `branch`           | No           | Offset (`page`/`limit`)  | —                                               |
| `POST /api/v1/departments`                 | `platform.department.manage`  | `company`          | No           | Unique `(company, code)` | `department.created` (atomic)                   |
| `PATCH /api/v1/departments/:id`            | `platform.department.manage`  | `company`          | No           | Optimistic `version`     | `department.updated` (atomic)                   |
| `POST /api/v1/departments/:id/deactivate`  | `platform.department.manage`  | `company`          | No           | Optimistic `version`     | `department.deactivated` (atomic)               |
| `GET /api/v1/users`                        | `identity.user.read`          | `company`          | No           | Offset (`page`/`limit`)  | —                                               |
| `GET /api/v1/users/:id`                    | `identity.user.read`          | `company`          | No           | `404` cross-tenant safe  | —                                               |
| `POST /api/v1/users/:id/suspend`           | `identity.user.suspend`       | `tenant`           | **Yes**      | Self/last-admin guard    | `user.suspended` (atomic)                       |
| `POST /api/v1/users/:id/activate`          | `identity.user.suspend`       | `tenant`           | **Yes**      | Reason required          | `user.activated` (atomic)                       |
| `POST /api/v1/memberships`                 | `identity.membership.manage`  | `company`          | **Yes**      | Idempotent upsert        | `membership.granted` (atomic)                   |
| `POST /api/v1/memberships/:id/revoke`      | `identity.membership.manage`  | `company`          | **Yes**      | Cascades branch revoke   | `membership.revoked` (atomic)                   |
| `GET /api/v1/permissions`                  | `identity.permission.read`    | `company`          | No           | Read-only registry       | —                                               |
| `GET /api/v1/roles`                        | `identity.role.read`          | `company`          | No           | System + tenant custom   | —                                               |
| `POST /api/v1/roles`                       | `identity.role.create`        | `tenant`           | **Yes**      | Delegation policy check  | `role.created` (atomic)                         |
| `PATCH /api/v1/roles/:id`                  | `identity.role.update`        | `tenant`           | **Yes**      | System-role immutable    | `role.updated` (atomic)                         |
| `POST /api/v1/role-assignments`            | `identity.role.assign`        | `company`          | **Yes**      | Anti-escalation checks   | `role.assigned` (atomic)                        |
| `POST /api/v1/role-assignments/:id/revoke` | `identity.role.assign`        | `company`          | **Yes**      | Last-admin guard         | `role.revoked` (atomic)                         |
| `GET /api/v1/invitations`                  | `identity.invitation.read`    | `company`          | No           | Offset (`page`/`limit`)  | —                                               |
| `POST /api/v1/invitations`                 | `identity.user.invite`        | `company`          | No           | Local capture (no email) | `invitation.created` (atomic)                   |
| `POST /api/v1/invitations/:id/cancel`      | `identity.invitation.cancel`  | `company`          | No           | Pending-only check       | `invitation.cancelled` (atomic)                 |
| `POST /api/v1/invitations/accept`          | `@AllowProvisioningAuth()`    | Verified JWT       | No           | `FOR UPDATE` single-use  | `invitation.accepted` (atomic)                  |
| `GET /api/v1/security-audit-events`        | `security.audit.read`         | `company`          | No           | Offset, strictly RO      | —                                               |

The company workspace uses `GET /api/v1/workspace-events` with `identity.permission.read` to list company event labels. `POST /api/v1/workspace-events` and `PATCH /api/v1/workspace-events/:id` also require `identity.role.assign` and MFA. Linked workflows have one display label per company. The catalogue stores presentation labels and its writes record security audit events in the same transaction.

`GET /api/v1/users/:id/company-access` requires `identity.user.read` and `identity.role.read` in the selected company. It returns the member's company status and active direct company role assignments. The workspace uses the existing role assign and revoke endpoints for changes.

## Posted journal search

`GET /api/v1/accounting/ledger/journals/search?search=...` resolves a posted journal by its exact ID or case-insensitive journal number within the selected legal company. It requires `accounting.ledger.read` and returns at most ten headers. Ticket sale and supplier-payment journals require `travel.ticketing.cost`, consistent with journal detail access. The response is `{ items: PostedJournal[] }`.

Supplier payments use the scoped ticket document lifecycle. The [supplier settlement API and approval contract](../accounting/phase-08-ticketing-contract.md#supplier-payments) specifies the open-item lookup, withdrawal, permissions and operation reconciliation.

## Supplier-payment bookkeeping corrections

A scoped `POST /api/v1/travel/ticketing/documents` accepts `kind: supplier_correction` with originalPaymentId, mode, accountingDate, explicit allocationId/amount pairs, reason, evidenceReference and the existing backdate reason when required. Each revision uses its own independent check, approval and nominated executor. The service resolves supplier, currency, original funding and AP, and journal from the posted payment. Read a payment or correction through the existing document detail endpoint. A posted payment includes its correctable allocations and linked correction history for authorized cost readers. Resolve lost command replies at the existing scoped operations endpoint. Limit or timeline violations return 422. A changed replay or stale review returns 409. Cash movements expose corrective adjustments separately from receipts and payments. See the [accounting contract](../accounting/supplier-payment-corrections.md).
