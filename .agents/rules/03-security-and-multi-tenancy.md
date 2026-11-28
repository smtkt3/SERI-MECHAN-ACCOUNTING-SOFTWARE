# Workspace Rule 03 — Security, Multi-Tenancy & Audit Trail

Applies to authentication, authorisation, database queries, logging, API controllers, and workers.

## Multi-Tenant & Legal Company Isolation

1. **Logical Hierarchy:** `Platform -> Tenant -> Legal Company -> Branch / Department`.
2. **Backend-Resolved Scope:** Never trust `tenantId`, `companyId`, `branchId`, or roles supplied in request bodies, query params, or editable user metadata. Derive permitted scope strictly from verified Supabase JWT `sub` + PostgreSQL membership and RBAC tables.
3. **Database Defence-in-Depth:** Propagate scope through `AsyncLocalStorage`, and set transaction-scoped PostgreSQL variables (`SET LOCAL app.current_tenant_id`, `SET LOCAL app.current_company_id`) within the same database transaction as all tenant-scoped Prisma and native SQL queries. Never use session-level `SET` on pooled connections.
4. **Segregation of Duties (SoD):** Makers cannot approve their own journals, payment vouchers, credit-limit overrides, bank-detail changes, cashier variances, or payroll runs. Auditors have time-limited read-only scope and cannot post journals.

## Authentication & Secrets

1. **Supabase Auth Only:** Verify JWT signatures via Supabase JWKS (`jose`), validating `iss`, `aud`, `exp`, and allowed asymmetric algorithms (`ES256`/`RS256`). Never parse unverified claims.
2. **Zero Committed Secrets:** Never commit `.env` files, database passwords, Supabase service keys, JWT secrets, or external provider tokens.
3. **Private Storage Only:** Store supporting financial evidence in private Supabase Storage buckets accessed via authorised, short-lived signed URLs with SHA-256 hashes and metadata in PostgreSQL.

## Logging & Financial Audit Trail

1. **Sensitive Data Redaction:** Never log passwords, bearer tokens, cookies, API keys, bank account numbers, passport/NRIC identifiers, or employee salaries. Keep Pino `redact` rules updated whenever sensitive fields are added.
2. **Error Responses:** Return RFC 9457 Problem Details (`application/problem+json`) with `correlationId`. Never expose stack traces or raw SQL errors in production.
3. **Four-Stream Audit Separation:** Keep application logs, security audit logs, financial audit trails (append-only, capturing actor, tenant, company, entity, before/after, reason, approval, correlation ID), and accounting transaction history strictly separated.
