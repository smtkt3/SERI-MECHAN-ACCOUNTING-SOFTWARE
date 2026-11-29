# Workspace Rule 03 — Security, Multi-Tenancy & Audit Trail

Applies to authentication, authorisation, database queries, logging, API controllers, and workers.

## Multi-Tenant & Legal Company Isolation

1. **Logical Hierarchy:** `Platform -> Tenant -> Legal Company -> Branch / Department`.
2. **Backend-Resolved Scope & Fail-Closed RLS:** Never trust `tenantId`, `companyId`, `branchId`, roles, or `user_metadata` supplied by a client. Verify Supabase JWT (`jose`, `ES256`/`RS256` JWKS) and resolve memberships via non-recursive `platform.resolve_user_memberships` (caller-restricted via AST tests; `platform.external_identities` carries zero runtime grants + `FORCE RLS`). Bind transaction-scoped `SET LOCAL` variables (`app.current_tenant_id`, explicit `app.current_scope_level`, `app.current_company_id`, `app.current_branch_id`, `app.current_actor_id`) inside the same DB transaction. An absent `companyId` or `branchId` MUST NEVER silently widen scope.
3. **Deny-By-Default RBAC, Cross-Scope Governance, Concurrency & MFA:** Every business endpoint requires `@RequirePermission(...)` (plus application-layer `AuthorizationPolicyService`); only `/health/live` and `/health/ready` are `@Public()`. Enforce `@erp/permissions` anti-escalation rules, tenant-scoped suspension (`tenant_memberships.status`; global `platform.users` is `SELECT`-only for runtime and mutable only by verified Platform Super Admins via `platform.set_global_user_status`), row-locked (`FOR UPDATE`) last-admin & concurrent-revocation checks, authoritative verified email ownership + live inviter/org revalidation on invitation acceptance, and verified JWT `aal2` MFA on sensitive operations (`MFA_ENFORCEMENT_MODE=enforced`, `INVITATION_DELIVERY_MODE=local_capture` prohibited in staging/production).
4. **Segregation of Duties (SoD):** Makers cannot approve their own journals, payment vouchers, credit-limit overrides, bank-detail changes, cashier variances, or payroll runs. Auditors are strictly read-only.
5. **Append-Only Security Audit:** `audit.security_events` grants runtime `SELECT, INSERT` only (reinforced by DB trigger); successful admin mutations audit inside the same transaction, while auth/policy denials audit via isolated rate-bounded standalone transactions.

## Authentication & Secrets

1. **Supabase Auth Only:** Verify JWT signatures via Supabase JWKS (`jose`), validating `iss`, `aud`, `exp`, and allowed asymmetric algorithms (`ES256`/`RS256`). Never parse unverified claims.
2. **Zero Committed Secrets:** Never commit `.env` files, database passwords, Supabase service keys, JWT secrets, or external provider tokens.
3. **Private Storage Only:** Store supporting financial evidence in private Supabase Storage buckets accessed via authorised, short-lived signed URLs with SHA-256 hashes and metadata in PostgreSQL.

## Logging & Financial Audit Trail

1. **Sensitive Data Redaction:** Never log passwords, bearer tokens, cookies, API keys, bank account numbers, passport/NRIC identifiers, or employee salaries. Keep Pino `redact` rules updated whenever sensitive fields are added.
2. **Error Responses:** Return RFC 9457 Problem Details (`application/problem+json`) with `correlationId`. Never expose stack traces or raw SQL errors in production.
3. **Four-Stream Audit Separation:** Keep application logs, security audit logs, financial audit trails (append-only, capturing actor, tenant, company, entity, before/after, reason, approval, correlation ID), and accounting transaction history strictly separated.
