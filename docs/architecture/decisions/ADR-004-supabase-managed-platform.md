# ADR-004: Selection of Supabase as Managed PostgreSQL, Auth & Storage Platform

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** Master Blueprint V2 AWS RDS / S3 / managed OIDC proposal

## Context

Early-stage enterprise delivery for Seri Mechan Travel Sdn. Bhd. benefits from a unified managed PostgreSQL platform providing Point-in-Time Recovery (PITR), Supavisor connection pooling, OIDC/JWT authentication (Supabase Auth), and private S3-compatible document storage (Supabase Storage) without maintaining custom AWS VPC/IAM/RDS/Cognito Terraform stacks in Phase 01.

## Decision

1. Use **Supabase** as the managed provider for PostgreSQL, Authentication (`Supabase Auth`), and Document Storage (`Supabase Storage`).
2. Maintain strict **database portability**: all schemas, migrations, RLS policies, and queries remain standard PostgreSQL (no vendor-locked stored-procedure magic or direct frontend PostgREST dependencies).
3. Lock down Supabase's public Data API (PostgREST): revoke `anon` and `authenticated` privileges on all financial tables so every read/write passes through NestJS.
4. Isolate Development, Staging, and Production into completely separate Supabase projects; never connect Phase 01 AI sessions to remote Supabase instances without explicit approval.

## Consequences

- **Positive:** Rapid provisioning of managed PostgreSQL + Auth + Storage, built-in Supavisor pooling, clean migration path to dedicated PostgreSQL/RDS later if enterprise tenants demand sovereign hosting.
- **Trade-offs:** Requires careful dual-URL Supavisor setup (ADR-013) and strict discipline never to leak `service_role` keys or allow browser-to-database financial writes.
