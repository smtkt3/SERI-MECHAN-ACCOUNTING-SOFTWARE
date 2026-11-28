# ADR-014: Financial Audit Trail Architecture and Statutory Retention

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Malaysian companies are subject to SSM Companies Act 2016 section 245 (minimum 7-year retention of accounting records) and independent external financial audits. Mixing operational debug logs with financial audit trails compromises audit integrity, causes PII leakage, and fails auditor evidence tie-outs.

## Decision

1. Maintain **four strictly separated observability and audit streams**:
   - **Application Logs** (Pino JSON, redacted, operational retention).
   - **Security Audit Logs** (auth failures, role/permission mutations, exports, emergency break-glass access).
   - **Financial Audit Trail** (`financial_audit_events`, append-only PostgreSQL table capturing `tenant_id`, `company_id`, `branch_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `occurred_at`, `correlation_id`, redacted `before_state`, redacted `after_state`, `reason`, `approval_id`, `source_ref`, `integration_ref`).
   - **Accounting Transaction History** (immutable posted `journal_headers`/`journal_lines`, reversal chains, and SHA-256 document evidence links).
2. Revoke `UPDATE` and `DELETE` on `financial_audit_events` for the application runtime DB role and enforce append-only triggers (Phase 02).
3. Support statutory retention policies (`>= 7 years`) and **Legal Hold** overrides that block automated deletion.
4. Explicitly document that an append-only database table alone does **not** guarantee absolute immutability against privileged DB superusers; plan periodic cryptographic hash-chaining and off-site WORM archival for Phase 06 production hardening.

## Consequences

- **Positive:** Auditor-ready evidence lineage from financial statement line to source document and actor approval; clean PDPA redaction; honest security posture.
- **Trade-offs:** High write volume on `financial_audit_events` at enterprise scale, addressed later via declarative time-range partitioning once measured load justifies (ADR-023).
