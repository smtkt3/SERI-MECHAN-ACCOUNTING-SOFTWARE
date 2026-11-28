# Enterprise Security & Financial Audit Trail Architecture

> **Core Principle:** Default-deny, least privilege, defence-in-depth across Edge (Cloudflare), Application (NestJS 12 + Fastify 5), Identity (Supabase Auth), Database (PostgreSQL RLS across 12 logical schemas + least-privilege roles), Storage (private buckets), and Audit (4-layer separation).
> **Phase 01B Alignment:** Updated to reflect remediated HTTP security headers, Swagger production exposure defaults, bounded proxy trust, Malaysian statutory log redaction, and the approved phased roadmap (Phase 03 IAM, Phase 12 Audit Centre & WORM archival).

---

## 1. Authentication Architecture (Supabase Auth + NestJS JWKS)

- **Single Identity Provider:** Supabase Auth is the sole identity provider. No secondary password table may be introduced.
- **JWT Verification Contract (`@erp/contracts` -> implemented in Phase 03 IAM):**
  - Verify cryptographic signature via Supabase JWKS (`https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`) using `jose` (`createRemoteJWKSet` + `jwtVerify`), supporting asymmetric signing (`ES256`, `RS256`) and seamless signing-key rotation via `kid`.
  - Explicitly validate `iss` (`SUPABASE_AUTH_ISSUER`), `aud` (`SUPABASE_AUTH_AUDIENCE`, default `authenticated`), `exp`, and `nbf`.
  - Legacy symmetric `HS256` verification disabled by default and only permitted via explicit break-glass migration config if an older Supabase project has not yet rotated to asymmetric keys.
  - **Never** decode and trust unverified JWT payloads; **never** trust user-editable `user_metadata` for roles or tenant scope.
- **Honest Readiness Reporting (`MED-01`):** Until live Phase 03 JWKS verification is implemented, `SupabaseAuthConfigService` and `SupabaseStorageConfigService` report status `'configured'` (never `'up'`) when environment variables are present, or `'unconfigured'` when absent.
- **MFA & Session Controls:** Enforce MFA for Finance Controller, Treasury/Director, HR/Payroll, and Platform Admin roles (Phase 03+); support short-lived access tokens and server-side membership revocation.

---

## 2. Authorisation, Scope Enforcement & Segregation of Duties (SoD)

Every protected endpoint executes a layered guard pipeline (Phase 03+):

1. `SupabaseJwtAuthGuard` — verifies JWT and extracts `authUserId` (`sub`).
2. `TenantCompanyScopeGuard` — resolves authorised `tenantId`, `companyId`, and `branchIds` from PostgreSQL membership tables in `platform` schema (rejects unauthorised `x-company-id` / `x-branch-id` headers with `403`).
3. `PermissionGuard` — enforces granular `module:resource:action` permissions.
4. `ApprovalAndSoDPolicy` — enforces monetary thresholds and `approverUserId !== makerUserId`.

### Canonical Role & SoD Matrix (Blueprint V2 p. 61)

| Role                    | Permitted Scope                                                                                      | Hard Prohibited Controls                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Sales / Ticketing**   | Create customer orders, fulfilment tracking, view assigned customer credit & booking status          | Cannot post/modify journals, approve own credit overrides, release payments, or access payroll           |
| **Cashier**             | Receive payment, issue numbered receipts, request refunds, open/close assigned shift                 | Cannot approve own cash variance or modify closed shifts; requires two-person handover                   |
| **AR / AP Clerk**       | Record invoices/bills, allocate receipts, reconcile statements, draft payment vouchers               | Cannot approve own vouchers, unilaterally change supplier bank details, or reopen periods                |
| **Finance Controller**  | Approve posting rules, adjustment journals, reconciliations, and monthly close within authority      | Cannot silently edit posted journal lines; period reopen requires logged reason & approval               |
| **Treasury / Director** | Approve payment batches within authority limits; release authorised payments                         | No maker-checker bypass; requires independently verified payee bank details                              |
| **HR / Payroll**        | Maintain employees, draft payroll runs, review claims & statutory schedules                          | Payroll approval strictly separate from bank payment release; salary data hidden from non-HR             |
| **External Auditor**    | Read-only time-limited entity-scoped workspace, download audit pack, draft audit queries/adjustments | Cannot post journals, alter records, or access outside engagement scope/expiry                           |
| **Platform Admin**      | Infrastructure & tenant lifecycle administration                                                     | Cannot bypass ledger immutability or post business journals; emergency access time-limited & dual-logged |

---

## 3. HTTP, Network & Application Hardening (Implemented in Phase 01 / 01B)

- **Swagger Production Exposure (`HIGH-04`):** `SWAGGER_ENABLED` defaults to `false` in `staging` and `production` and `true` only in `development` and `test`. When disabled, `/api/docs` and `/api/docs-json` are not registered and return `404`.
- **Strict Global CSP (`HIGH-04`):** `@fastify/helmet` enforces a strict global Content Security Policy (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; object-src 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cross-Origin-Resource-Policy: same-origin` across all routes. When Swagger UI is explicitly enabled, an inline-script/style CSP exception is scoped strictly via an `onSend` hook to `/api/docs` and `/api/docs/*` only — never globally.
- **Bounded Proxy Trust (`MED-03`):** `FastifyAdapter` reads validated `TRUST_PROXY` from `@erp/config` (`false` by default, or explicit hop count integer `0..10`, `'loopback'`, or explicit trusted proxy CIDR/IP list). Unrestricted `trustProxy: true` is rejected by schema validation to prevent `X-Forwarded-For` spoofing and rate-limit bypass.
- **Rate Limiting & Health Exemption (`MED-03`):** `@fastify/rate-limit` enforces global defaults while explicitly exempting `/api/v1/health/live` via `allowList` so infrastructure liveness probes are never rate-limited. Multi-instance Redis-backed rate limiting will be wired in Phase 03+.
- **Strict CORS:** Explicit origin allowlist from `CORS_ALLOWED_ORIGINS` (comma-separated). Wildcard `*` is prohibited in `staging`/`production`; empty production allowlist denies cross-origin requests.
- **Sanitized Production Diagnostics (`MED-01`):** In `staging` and `production`, `/api/v1/health/ready` suppresses internal hostnames, ports, and raw PostgreSQL/Redis driver messages while emitting full redacted diagnostics to internal Pino logs.
- **Explicit HTTP Timeouts (`LOW-03`):** Fastify enforces bounded `connectionTimeout`, `requestTimeout`, `keepAliveTimeout`, and a strict `1 MiB` JSON `bodyLimit`.
- **File Security (Supabase Storage):** Private buckets only, server-side MIME & size allowlist, SHA-256 checksum recorded in PostgreSQL, short-lived signed URLs (`<= 300s`), access audit logging.
- **Zero Committed Secrets:** `.env*` gitignored (except safe `.env.example`), secret scanning in CI, Supabase privileged `service_role` keys strictly server-side and never exposed to any frontend bundle.

---

## 4. Sensitive Data Redaction & Correlation Standard (`MED-05`)

- **Unified Request Correlation:** Fastify `genReqId` is the single generator/sanitizer of request correlation IDs (`x-correlation-id`), propagating the identical ID into `request.id`, `AsyncLocalStorage`, Pino structured logs, response headers, and RFC 9457 Problem Details payloads.
- **Pino Structured Log Redaction (`@erp/observability`):** Enforces mandatory redaction across top-level and up to 4 nested object depths (`*`, `*.*`, `*.*.*`, `*.*.*.*`) plus `req.body` and sensitive request/response headers:
  - **Auth & Secrets:** `req.headers.authorization`, `req.headers.cookie`, `req.headers['x-api-key']`, `res.headers['set-cookie']`, `req.body`, `password`, `passphrase`, `token`, `accessToken`, `refreshToken`, `idToken`, `secret`, `clientSecret`, `apiKey`, `privateKey`, `serviceRoleKey`, `databaseUrl`, `connectionString`.
  - **Financial & Payment:** `bankAccount`, `bankAccountNumber`, `accountNumber`, `iban`, `swiftCode`, `cardNumber`, `cvv`, `cvc`, `pin`.
  - **Malaysian Statutory & PDPA Personal Data:** `passportNumber`, `nric`, `icNumber`, `mykad`, `tin`, `taxIdentificationNumber`, `epfNumber`, `kwspNumber`, `socsoNumber`, `perkesoNumber`, `eisNumber`, `pcbNumber`, `employeeIdNumber`, `salary`, `basicSalary`, `netPay`, `grossPay`.

---

## 5. Four-Stream Financial Audit Trail Architecture

| Stream                                | Storage                                                                 | Purpose                                                                                                                                                        | Mutability & Retention                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **1. Application Logs**               | Pino JSON -> Log Drain                                                  | Diagnostics, latency, event-loop lag, health                                                                                                                   | Ephemeral (30–90 days); PII/secrets/body redacted                                              |
| **2. Security Audit Logs**            | PostgreSQL `audit.security_audit_logs` + SIEM                           | Auth failures, RBAC changes, exports, break-glass access                                                                                                       | Append-only; >= 2–7 years                                                                      |
| **3. Financial Audit Trail**          | PostgreSQL `audit.financial_audit_events`                               | Actor, tenant, company, branch, action, entity type/ID, timestamp, correlation ID, before/after state (redacted), reason, approval ID, source/integration refs | Append-only (UPDATE/DELETE revoked for app role); >= 7 years (Companies Act s245) + Legal Hold |
| **4. Accounting Transaction History** | PostgreSQL `accounting.journal_headers` + `journal_lines` + SHA-256 ref | Authoritative immutable double-entry ledger & reversal chains                                                                                                  | Immutable posted rows; >= 7 years + Legal Hold                                                 |

> **Immutability Honesty Note:** An append-only PostgreSQL table enforced by database role permissions and triggers protects against application bugs and normal user tampering, **NOT** against a compromised infrastructure superuser. True tamper-evidence requires periodic cryptographic hash-chaining and independent write-once archival (e.g., WORM / Object-Locked off-site snapshots) scheduled for Phase 12 production hardening.

---

## 6. Backup, Continuity & Incident Response Targets

- **Proposed Production Targets (Pending Hosting Tier & Recovery Drill Verification):**
  - `RPO <= 15 minutes` (Supabase PostgreSQL automated PITR + encrypted off-site backups).
  - `RTO <= 4 hours` (verified via periodic restore rehearsal to isolated environment, reconciling restored GL trial balance).
- **Outage Continuity:** Documented fallback to pre-numbered emergency receipt/booking registers with controlled post-outage reconciliation and duplicate-provider-request checks.
- **Incident Response:** Detect -> Contain -> Preserve forensic logs/evidence -> Assess impact -> Notify affected stakeholders and JPDP/regulators per applicable Malaysian PDPA statutory deadlines.
