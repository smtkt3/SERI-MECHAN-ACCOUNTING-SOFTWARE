# ADR-012: Authentication and Authorisation Architecture

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Enterprise accounting requires strong authentication (with future MFA), clean key rotation, strict segregation of duties, and multi-tenant / multi-company / multi-branch authorisation without maintaining a fragile custom password database.

## Decision

1. Use **Supabase Auth** as the sole authoritative identity provider (no second password database).
2. Verify access JWTs inside NestJS using **`jose`** (`createRemoteJWKSet` + `jwtVerify`) against Supabase's JWKS endpoint (`https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`), enforcing asymmetric signature validation (`ES256` / `RS256`), `iss`, `aud`, `exp`, and automatic key rotation via `kid`.
3. Never trust decoded unverified JWTs, client-supplied role/tenant claims, or editable Supabase `user_metadata` for authorisation.
4. Manage all tenant memberships, legal-company memberships, branch scopes, roles, granular permissions, approval limits, SoD rules, and time-limited external auditor grants inside PostgreSQL IAM tables owned by Module 01 (contracts defined in Phase 01 `@erp/contracts`; full runtime guards implemented in Phase 02).
5. Prohibit direct frontend database writes to financial tables; all financial mutations flow exclusively through the NestJS API.

## Consequences

- **Positive:** Eliminates custom password/credential storage risk, supports zero-downtime JWKS key rotation and MFA, and ensures financial authorisation and SoD are strictly server-enforced and auditable.
- **Trade-offs:** Requires maintaining an application IAM membership sync layer keyed by Supabase `auth.users.id` (`sub`).
