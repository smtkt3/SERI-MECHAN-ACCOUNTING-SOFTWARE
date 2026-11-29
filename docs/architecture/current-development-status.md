# Current development status

**As of 29 November 2026 (Asia/Kuala_Lumpur)**

## Project and architecture

Enterprise travel-agency accounting ERP for Seri Mechan Travel Sdn. Bhd., designed for multi-tenant SaaS and multiple legal companies. The approved stack is Node.js, strict TypeScript, pnpm/Turborepo, NestJS/Fastify, Zod/OpenAPI, PostgreSQL 17 on Supabase, Prisma with parameterised SQL, Decimal.js, Supabase Auth/private Storage, Pino/OpenTelemetry, Redis/BullMQ and an independent worker. Vitest and Testcontainers verify PostgreSQL behaviour. The later frontend uses Next.js App Router and the approved design system.

The system is a modular monolith with vertical use cases, Clean Architecture boundaries, contract-first APIs and selective CQRS. PostgreSQL is authoritative across 12 logical schemas. Apply verified tenant, legal company and branch scope inside each transaction, enforce forced RLS and least privilege, and use the central accounting engine for future ledger posting. Async work uses the worker and transactional outbox.

## Phase and verification

- **Completed checkpoints:** Foundation 01–01C, database 02, IAM/security 03/03A, and Phase 04 financial configuration. Phase 04A hardening is in the existing working tree.
- **Git:** `main` at `03b7453f2895fe59da167cfaf279e38c687f5a43`. A Phase 04A checkpoint is proposed and requires explicit approval.
- **Implemented:** API/worker foundation, health, identity, memberships and organisation administration, permissions/MFA/SoD, security audit, company financial profiles and approvals, fiscal calendar, currencies and FX, COA/template/CSV import, control and posting mappings, numbering policies, dimensions and financial configuration audit.
- **Migrations:** 01–08 replayed locally under the restricted migration role. Hosted development was previously verified through 05. Migrations 06–08 remain pending. Migration 08 SHA-256 is `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4`.
- **Tests:** 122 fresh passes (72 unit, 8 architecture, 42 real PostgreSQL/API integration), zero failed and zero skipped in the final runs. Frozen install, Prisma validation, both typechecks, lint, formatting and uncached build passed. Registry audit returned zero production findings and two moderate findings across the full tree.
- **Blockers:** A separate local PostgreSQL check confirmed that changing account posting flags can leave active control/posting mappings in an invalid state. Resolve this before approving hosted deployment. The updated secure backup/restore procedure and hosted synthetic smoke checks remain pending. Phase 05 has no implementation and requires separate approval.

## Financial controls and next milestone

Use exact decimal strings and the isolated 80-digit `@erp/financial-math` working precision. Preserve the approved PostgreSQL `NUMERIC` scales and round explicitly at approved boundaries. Future journals must balance in base currency, record policy and historical FX identity, apply period locks and write audit/outbox effects within one transaction. Posted records are immutable and corrected via linked entries. Keep travel lifecycle and settlement states independent, preserve advance and wallet liabilities, treat airline deposits as assets, and separate BSP from direct-airline payables.

All eleven professional decisions `ACC-01`–`ACC-11` are open. Actual company posting requires approved configuration and recorded professional and internal sign-off. Resolve and verify the Phase 04A account-mapping finding before approving an exact hosted migration set. Phase 05 is Prompt 07 and remains gated separately.

## Authoritative references

- [Permanent repository rules](../../AGENTS.md) and [module boundaries](./module-boundaries.md)
- [Approved roadmap and crosswalk](./phase-01-implementation-plan.md#4-approved-multi-phase-roadmap-authoritative-sequence) and [requirements traceability](../requirements/requirements-traceability-register.md)
- [Phase 04A verification](./phase-04a-verification-report.md) and [Codex handover evidence](./codex-handover-report.md)
- [Hosted migration plan](../database/phase-04-hosted-migration-plan.md) and [tenant isolation/RLS](../database/tenant-isolation-and-rls.md)
- [Phase 05 integration contract](../accounting/phase-05-accounting-engine-contract.md) and [professional accounting decision register](../accounting/phase-04-accounting-decision-register.md)
