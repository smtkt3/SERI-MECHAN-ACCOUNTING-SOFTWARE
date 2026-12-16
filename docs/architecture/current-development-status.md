# Current development status

**15 December 2026 · Multi-country track.** See the [foundation review](multi-country-foundation-review.md) and [local workflow rehearsal](multi-country-workflow-rehearsal.md) for the subscriber API, Dhaka development workspace, isolated ledger tests and hosted release limits. These work stages are separate from the numbered ERP roadmap below.

**As of 30 November 2026 (Asia/Kuala_Lumpur)**

## Project and architecture

Enterprise travel-agency accounting ERP for Seri Mechan Travel Sdn. Bhd., designed for multi-tenant SaaS and multiple legal companies. The approved stack is Node.js, strict TypeScript, pnpm/Turborepo, NestJS/Fastify, Zod/OpenAPI, PostgreSQL 17 on Supabase, Prisma with parameterised SQL, Decimal.js, Supabase Auth/private Storage, Pino/OpenTelemetry, Redis/BullMQ and an independent worker. Vitest and Testcontainers verify PostgreSQL behaviour. The later frontend uses Next.js App Router and the approved design system.

The system is a modular monolith with vertical use cases, Clean Architecture boundaries, contract-first APIs and selective CQRS. PostgreSQL is authoritative across 12 logical schemas. Bind verified tenant, legal company and branch scope inside each transaction and enforce forced RLS and least privilege. All future ledger posting routes through the central accounting engine. Async work uses the worker and transactional outbox.

## Phase and verification

- **Completed local phases:** Foundation 01–01C, database 02, IAM/security 03/03A, financial configuration 04 and local Phase 04A remediation.
- **Git preservation checkpoint:** `768d85a4c0766c57e7956681fe33eda691d05b4a` preserves the original Phase 04A implementation and handover with the finding open. The [final remediation report](./codex-phase-04a-final-remediation-report.md) identifies the release candidate and verification.
- **Implemented:** API/worker, health, organisation and identity, permissions/MFA/SoD, security audit, company financial profiles and approvals, fiscal calendar, currencies and FX, COA/template/CSV import, control and posting mappings, numbering policies, dimensions and financial configuration audit.
- **Phase 04A hosted baseline:** The restricted migrator took hosted development to nine migrations after verification of an isolated encrypted-backup restore. This was the starting state for Phase 05B. [Phase 04A hosted deployment report](./codex-phase-04a-hosted-deployment-report.md)
- **Financial integrity:** Active mappings retain eligible accounts, using a per-company transaction lock before row writes. Calendar mutations take the separate company calendar lock before row access. Verified against direct restricted PostgreSQL and the NestJS API.
- **Hosted verification:** Both existing security smoke tests and the Phase 04A financial smoke passed. Hosted checks covered real MFA, tenant and company isolation, branch restrictions, account eligibility, audited mapping changes, failed transaction rollback and Data API denial.

- **Phase 04A verification:** 145 local tests passed with zero failures and zero skips. This includes 54 PostgreSQL/API cases and 11 test-target safety cases. A same-snapshot two-archive restore verified all nine migration hashes and restored tenant isolation. Integration tests create fresh local PostgreSQL containers and reject external overrides.

## Phase 05 and Phase 05A local checkpoint

The central accounting engine implements immutable journals and full reversals, exact multi-currency effects, independent approval evidence, transaction-safe numbering, durable idempotency, and atomic financial audit and outbox persistence. The Phase 05A review verified that new receipts bind the resolved financial effects and that finalisation validates the journal's exact audit and outbox evidence. The local checkpoint passed 187 tests with zero failures and zero skips. The populated PostgreSQL 17 rehearsal verified all 12 migrations, rollback and recovery after a controlled Migration 11 failure, and zero Prisma schema drift. The refreshed production API image passed local liveness and database readiness checks. [Phase 05 completion report](./phase-05-completion-report.md) · [Phase 05A release review](./phase-05a-release-review.md)

## Phase 05B hosted development deployment

On 29 November 2026, the restricted migrator applied Migrations 10–12 to `travel-accounting-erp-dev` after the fresh encrypted hosted Phase 04A backup restored and reconciled in isolated PostgreSQL 17. That deployment established the 12-migration baseline with zero Prisma drift and 37 application tables. The PostgreSQL catalog matched the reviewed release and all six tables added in Phase 05B had forced RLS. [Phase 05B hosted deployment report](./phase-05b-hosted-deployment-report.md) · [Hosted deployment plan](../database/phase-05-hosted-migration-plan.md)

The reviewed image connected to hosted PostgreSQL and authenticated the existing synthetic users. Hosting remained local to the smoke runner. Tests verified configuration-readiness blockers, application denials and direct runtime denial. All six ledger and evidence tables remained empty. Positive journal posting, reversal and concurrency were verified locally. The hosted receipt and profile gateway paths require an authorised AAL2 posting identity and genuine approval workflow. The hosted Phase 05B release has no issuer, automated service principal or outbox relay.

## Phase 06 local journal workflow and General Ledger

Phase 06 adds manual journal preparation, immutable revisions, submitted review evidence, independent approval issuance, posting and reconciliation, and full-reversal requests. The engine remains the only ledger writer. Posted enquiry, account ledger and the company trial balance use committed effects, exact decimal strings and a transactional ledger version for consistent continuation.

Migration 13 passed a populated upgrade and fresh replay. The implementation checkpoint passed 199 tests and both production container smoke checks. A focused Phase 06A run passed 42 PostgreSQL integration tests, including the overlapping withdrawal race and reader access revocation between pages. [Phase 06 verification](./phase-06-implementation-report.md) · [Workflow architecture](./phase-06-journal-workflow-and-ledger.md)

## Phase 06A hosted development deployment

On 29 November 2026 at 19:44 in Asia/Kuala_Lumpur, the restricted migrator applied Migration 13 after the fresh encrypted 12-migration backup was restored and upgraded in isolated PostgreSQL 17. Hosted development has 13 finished checksums, zero Prisma drift, 42 application tables and 38 forced-RLS tables. The live catalog matched the upgraded restore and existing financial and approval evidence reconciled. [Phase 06A deployment report](./phase-06a-hosted-deployment-report.md) · [Hosted migration plan](../database/phase-06-hosted-migration-plan.md)

The local production image verified hosted database readiness and real Supabase ES256 sign-ins. Both existing synthetic identities returned AAL1. Permission and scope denials limited Phase 06A smoke to access enforcement. Successful hosted draft, company report, approval and posting flows were unexecuted. The hosted ledger is empty, and only 18 denied security audit events were retained by the successful smoke run.

## Phase 07 local accounting workspace

The Next.js workspace covers legal company selection, readiness, journal drafting, independent review and approval, nominated posting and recovery, original and reversal enquiry, General Ledger and trial balance. Browser acceptance uses the production frontend, real NestJS accounting APIs and isolated PostgreSQL with a loopback Auth fixture. The additional read-only Migration 14 supplies scoped executor choices and approval provenance on the local database. [Phase 07 local frontend report](./phase-07-local-frontend-report.md)

## Phase 07A development verification

Phase 07A corrected recovery across web restarts, retired the opaque session before draining in-flight Auth work on logout, and fixed clipped journal totals at 390 px. Seven Chromium tests and 42 focused PostgreSQL tests passed. The visual review uses captures from the corrected build. The 13-migration encrypted hosted snapshot restored successfully and accepted the exact Migration 14. Hosted development now has 14 completed checksums and the 2,677-entry catalog matched the restored reference. [Phase 07A report](./phase-07a-release-verification-report.md) · [Staging proposal](./phase-07a-application-staging-proposal.md)

The local production web/BFF verified real Supabase sign-in, refresh after the provider's 900-second expiry and logout. A temporary authenticator factor raised one established synthetic session to AAL2, was removed at AAL2, and left the original inventory intact. Hosted accounting retained its existing permission and branch-scope restrictions. All 41 non-security-audit table digests and Prisma history matched through the smoke, with four expected security denials appended.

## Phase 08 local ticketing and collections

Phase 08 covers recorded B2B and direct ticket sales on supplier credit, scoped customer and supplier open items, fully allocated cash and bank vouchers, and historical statements and dashboard reconciliation. Finalisation uses the existing approved central engine transaction. Migration 15 adds the new business sources following the 14-migration Phase 07A checkpoint. [Implementation and evidence](./phase-08-implementation-report.md) · [Ticketing and metric contract](../accounting/phase-08-ticketing-contract.md) · [Migration and future hosted gates](../database/phase-08-local-migration-plan.md)

Phase 08 work is local. Hosted development's last verified checkpoint is Phase 07A. Public application staging and actual-company use require their own authorisation and configuration.

The local Master Entry follow-up uses a single Dashboard entry and the compact receipt and ticket layout. Migration 16 supplies company routes, sectors, carriers and sources to the scoped catalog. Existing agent management is available under Agent Info. Ticketing uses the selected route's sector and retains its source name in the saved revision. [Master Entry migration](../database/phase-08-local-migration-plan.md#master-entry-follow-up)

The local Sabre follow-up adds scoped known-reference retrieval, original-issue reconciliation with manual sales and a Developer Hub for redacted upstream diagnostics. Live Sabre CERT accepted OAuth v3 and getBooking v1 and returned one already-issued ticket with a verified passenger association, amount and issuing PCC. Production retrieval, account-enabled SOAP, supplementary document services and PCC-wide discovery require separate entitlement and verification. [Sabre import and setup](../accounting/sabre-import.md)

The Sabre ENS follow-up adds an authenticated intake queue, independent scheduled processing of delivered notifications and a Receipt review list. Exact company Master Entry mappings distinguish direct customers and agents when the source booking provides its customer reference. In the authorised live CERT response, the accounting item reported Cash and the customer reference was absent. The live ENS subscription, desktop replacement coverage and production delivery timing remain open. [ENS setup](../accounting/sabre-ens.md)

Ticketing → Refund supports finding posted receipts, selecting ticket rows and saving independently entered supplier and customer refund details as drafts. Refund Compare reconciles those drafts with supplier files by ticket number and explicit supplier amount. Priced refunds support a per-refund airline penalty bearer, agency fee, due offset and evidenced payout. Partial and full settlement use the independently approved journal workflow. Production recognition and account mappings require company finance approval. [Refund register and drafts](../accounting/phase-08-ticketing-contract.md#refund-register-and-drafts)

## Financial controls and next milestone

The local IUR intake uses the existing office Print Module folder as the source for Receipt and Developer Hub. Migration 21 stores selected fields and linked sale drafts within company scope. Office connectivity, live feed layout and live timing require a pilot on the source machine or its read-only share. [IUR bridge and receipt workflow](../accounting/sabre-iur.md)

Use exact decimal strings and the isolated 80-digit `@erp/financial-math` working precision. Preserve the approved PostgreSQL `NUMERIC` scales and round explicitly at approved boundaries. Journals balance in base currency, retain historical policy and FX references, respect period locks and commit audit and outbox effects in one transaction. Posted records are immutable and corrected via linked entries. Keep travel lifecycle and settlement states independent, preserve advance and wallet liabilities, treat airline deposits as assets, and separate BSP from direct-airline payables.

All professional decisions `ACC-01`–`ACC-11` remain open. Actual company posting requires approved configuration, recorded professional and internal sign-off, and authorised use of the controlled issuer. The local release covers manual journals, ledger reporting, and the supported ticketing and collection case. Recurring journals, legacy opening balances, automatic accruals, FX revaluation and relay activation remain deferred.

## Authoritative references

- [Permanent repository rules](../../AGENTS.md) and [module boundaries](./module-boundaries.md)
- [Approved roadmap and crosswalk](./phase-01-implementation-plan.md#4-approved-multi-phase-roadmap-authoritative-sequence) and [requirements traceability](../requirements/requirements-traceability-register.md)
- [Original Phase 04A verification](./phase-04a-verification-report.md), [Codex handover](./codex-handover-report.md) and [final remediation evidence](./codex-phase-04a-final-remediation-report.md)
- [Hosted migration plan](../database/phase-04-hosted-migration-plan.md), [hosted deployment report](./codex-phase-04a-hosted-deployment-report.md), [backup and recovery](../database/backup-and-recovery.md) and [tenant isolation/RLS](../database/tenant-isolation-and-rls.md)
- [Phase 05 integration and lock contract](../accounting/phase-05-accounting-engine-contract.md) and [professional accounting decision register](../accounting/phase-04-accounting-decision-register.md)

The 73-page Master Blueprint V2 was supplied as a reference outside the checkout. Its workflow, posting and report ranges correspond to the itemised register. The checkout retains that register and the approved roadmap.
