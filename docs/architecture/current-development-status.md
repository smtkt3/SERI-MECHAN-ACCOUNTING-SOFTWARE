# Current development status

**As of 29 November 2026 (Asia/Kuala_Lumpur)**

## Project and architecture

Enterprise travel-agency accounting ERP for Seri Mechan Travel Sdn. Bhd., designed for multi-tenant SaaS and multiple legal companies. The approved stack is Node.js, strict TypeScript, pnpm/Turborepo, NestJS/Fastify, Zod/OpenAPI, PostgreSQL 17 on Supabase, Prisma with parameterised SQL, Decimal.js, Supabase Auth/private Storage, Pino/OpenTelemetry, Redis/BullMQ and an independent worker. Vitest and Testcontainers verify PostgreSQL behaviour. The later frontend uses Next.js App Router and the approved design system.

The system is a modular monolith with vertical use cases, Clean Architecture boundaries, contract-first APIs and selective CQRS. PostgreSQL is authoritative across 12 logical schemas. Bind verified tenant, legal company and branch scope inside each transaction and enforce forced RLS and least privilege. All future ledger posting routes through the central accounting engine. Async work uses the worker and transactional outbox.

## Phase and verification

- **Completed local phases:** Foundation 01–01C, database 02, IAM/security 03/03A, financial configuration 04 and local Phase 04A remediation.
- **Git preservation checkpoint:** `768d85a4c0766c57e7956681fe33eda691d05b4a` preserves the original Phase 04A implementation and handover with the finding open. The [final remediation report](./codex-phase-04a-final-remediation-report.md) identifies the release candidate and verification.
- **Implemented:** API/worker, health, organisation and identity, permissions/MFA/SoD, security audit, company financial profiles and approvals, fiscal calendar, currencies and FX, COA/template/CSV import, control and posting mappings, numbering policies, dimensions and financial configuration audit.
- **Migration state:** Migrations 01–09 are applied in hosted development. On 29 November 2026, the encrypted pre-deployment backup was restored and verified in isolated PostgreSQL 17. The restricted migrator then applied approved Migrations 06–09. All nine hosted checksums match the repository and Prisma reports no schema drift. [Hosted deployment report](./codex-phase-04a-hosted-deployment-report.md)
- **Financial integrity:** Active mappings retain eligible accounts, using a per-company transaction lock before row writes. Calendar mutations take the separate company calendar lock before row access. Verified against direct restricted PostgreSQL and the NestJS API.
- **Hosted verification:** Both existing security smoke tests and the Phase 04A financial smoke passed. Hosted checks covered real MFA, tenant and company isolation, branch restrictions, account eligibility, audited mapping changes, failed transaction rollback and Data API denial.

- **Verification:** 145 local tests passed with zero failures and zero skips. This includes 54 PostgreSQL/API cases and 11 test-target safety cases. A same-snapshot two-archive restore verified all nine migration hashes and restored tenant isolation. Integration tests create fresh local PostgreSQL containers and reject external overrides.

## Financial controls and next milestone

Use exact decimal strings and the isolated 80-digit `@erp/financial-math` working precision. Preserve the approved PostgreSQL `NUMERIC` scales and round explicitly at approved boundaries. Future journals must balance in base currency, record historical policy and FX references, apply period locks and write audit/outbox effects within one transaction. Posted records are immutable and corrected via linked entries. Keep travel lifecycle and settlement states independent, preserve advance and wallet liabilities, treat airline deposits as assets, and separate BSP from direct-airline payables.

All professional decisions `ACC-01`–`ACC-11` remain open. Actual company posting requires approved configuration and recorded professional and internal sign-off. The approved Phase 04A hosted migration and recovery gates passed. Phase 05 is Prompt 07 and requires separate approval.

## Authoritative references

- [Permanent repository rules](../../AGENTS.md) and [module boundaries](./module-boundaries.md)
- [Approved roadmap and crosswalk](./phase-01-implementation-plan.md#4-approved-multi-phase-roadmap-authoritative-sequence) and [requirements traceability](../requirements/requirements-traceability-register.md)
- [Original Phase 04A verification](./phase-04a-verification-report.md), [Codex handover](./codex-handover-report.md) and [final remediation evidence](./codex-phase-04a-final-remediation-report.md)
- [Hosted migration plan](../database/phase-04-hosted-migration-plan.md), [hosted deployment report](./codex-phase-04a-hosted-deployment-report.md), [backup and recovery](../database/backup-and-recovery.md) and [tenant isolation/RLS](../database/tenant-isolation-and-rls.md)
- [Phase 05 integration and lock contract](../accounting/phase-05-accounting-engine-contract.md) and [professional accounting decision register](../accounting/phase-04-accounting-decision-register.md)

The 73-page Master Blueprint V2 was supplied as a reference outside the checkout. Its workflow, posting and report ranges correspond to the itemised register. The checkout retains that register and the approved roadmap.
