# ADR-019: Financial Document Storage via Private Supabase Storage Buckets

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** Master Blueprint V2 AWS S3 bucket proposal

## Context

Independent Malaysian audits require verifiable supporting evidence (supplier invoices, official receipts, signed bank transfer proofs, raw BSPlink billing files, bank CSV statements, payroll statutory receipts, tenancy agreements, MyInvois archives) retained for >= 7 years under Companies Act 2016 s245 while protecting confidential financial and passenger/employee PII.

## Decision

1. Store binary evidence objects exclusively in **private Supabase Storage buckets** (never public buckets).
2. Store authoritative document metadata in PostgreSQL (owned by Module 27 `documents`): `tenant_id`, `company_id`, `storage_bucket`, `object_key`, `sha256_hash`, `mime_type`, `byte_size`, `uploaded_by`, `linked_entity_type`, `linked_entity_id`, `retention_until`, and `legal_hold`.
3. Enforce strict server-side authorisation in NestJS before generating **short-lived signed upload/download URLs** (default TTL `<= 300` seconds) and record every access event in `document_access_logs`.
4. Define the storage port and contract types in `@erp/contracts` during Phase 01; implement full upload/download and legal-hold enforcement in Phase 02.

## Consequences

- **Positive:** Prevents unauthorised link sharing or public bucket leaks, preserves cryptographic SHA-256 tamper verification for auditors, enforces legal holds in PostgreSQL, and uses S3-compatible paths for future portability.
- **Trade-offs:** Clients cannot cache permanent document URLs; they request fresh signed URLs via authorised NestJS endpoints.
