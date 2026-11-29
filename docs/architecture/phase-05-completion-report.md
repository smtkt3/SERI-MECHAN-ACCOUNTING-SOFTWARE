# Phase 05 completion report

**As of 29 November 2026, Asia/Kuala_Lumpur**

## 1. Executive summary

The central engine posts one authorised double-entry journal, financial audit event and outbox event in a single company-scoped PostgreSQL transaction. Full reversals are separate immutable journals. Phase 05 has been implemented and verified locally. The proposed Supabase deployment and final local checkpoint await review.

## 2. Verified starting Git checkpoint

The local implementation baseline was `d273c62bf337240ec057cdf523c6e82e78b6a4bf`. The clean starting HEAD was the hosted documentation checkpoint `2a866f75c7aac5bd7c55a875a0a4fce173549378`. Migrations 01–09 are byte-identical to that implementation checkpoint. The hosted database remains at the previously verified nine migrations.

## 3. Architecture

The engine consists of a framework-independent domain package, an internal NestJS application service and a private scoped PostgreSQL gateway. Other modules will supply approved business effects. Accounting owns resolution, posting, immutability, reconciliation and evidence. [Architecture](./phase-05-accounting-engine-architecture.md)

## 4. Packages and modules

`@erp/accounting-engine` validates canonical commands and independently computes exact effects using `@erp/financial-math`. The accounting module exports `JournalPostingService`. Its adapter uses the existing unified Prisma transaction. There is no public posting controller.

## 5. Database models

The six new tables are `accounting.posting_authorizations`, `accounting.journal_entries`, `accounting.journal_lines`, `accounting.document_number_counters`, `audit.financial_posting_events` and `integration.outbox_events`. Composite ownership keys protect periods, accounts, mappings, currencies, FX, dimensions, history and references. The journal header doubles as the idempotency receipt and carries the full-reversal link.

## 6. Migration names and SHA-256 checksums

| Migration directory                                    | SHA-256                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `20261129050000_phase05_journal_and_posting_evidence`  | `883cf6a94f2798672adb380653420bcfaa31b95df32c66d882ab7db4548259b9` |
| `20261129050100_phase05_posting_integrity_and_gateway` | `c387b2e8ece436e682d2682a98db033efd25e55b893e9a593a88457ab5876d5e` |

Both migrations use explicit PostgreSQL transactions and bounded DDL waits. The first introduces models, indexes, FKs and forced RLS. The second installs the runtime gateway, custom integrity and immutability controls, and reuses the four existing journal permission codes.

## 7. Standard posting command

The command carries stable source, accounting and business dates, approved intent and exact decimal line effects. Scope, actor, AAL2 and correlation derive from verified backend context. The command never accepts client-supplied base debit or credit. [Posting command contract](../accounting/phase-05-posting-command-contract.md)

## 8. Numerical integrity

Decimal.js uses the existing isolated 80-significant-digit context. PostgreSQL computes exact `NUMERIC` effects independently. Transaction amounts meet currency minor-unit rules and `NUMERIC(20,4)` storage. Historical rates use `NUMERIC(20,10)`. The engine rejects zero effects, excess precision, overflow and imbalance. It rounds once using the recorded policy and never inserts an automatic balancing line.

## 9. Financial policy resolution

The gateway requires an approved profile with professional evidence and the applicable approved or superseded historical policy version. It records the exact version. Actual company policies remain open. Test approval references are synthetic and confined to disposable PostgreSQL.

## 10. Period locking

The gateway locks calendar before COA, pins the current config and permits only open ordinary periods in open years. Blocking and reopening cases use independent PostgreSQL sessions. Soft-lock and adjustment overrides remain gated. [Financial invariants and locking](../accounting/phase-05-financial-invariants-and-locking.md)

## 11. Account, mapping and dimension validation

Posting resolves the scoped active account and effective posting or control mapping, checks currency and expected classification, and requires a subledger reference for control accounts. It validates branch, department and active typed dimensions. Posted account structural fields and the profile's first-use anchors are protected.

## 12. Multi-currency

Same-currency rate one and approved historical direct foreign rates are supported. The journal preserves original currency, amount, rate ID, rate date, source and quotation. Positive effects must balance in base currency. Reversal uses historical amounts unchanged even under a different current policy.

## 13. Numbering

The exact branch policy takes precedence over company fallback. The rendered company-specific namespace survives policy replacement and distinct reset boundaries remain visible. Concurrent allocators cannot commit duplicate numbers. Sequence exhaustion and transaction rollback leave current allocated history intact. Preview remains non-consuming.

## 14. Idempotency

Database uniqueness covers key and source occurrence. Canonical exact strings bind equivalent retries to the stored journal. Same-key payload mismatch and same-event different-key duplication fail closed. Existing results are reauthorised before replay and need no new number or current period. [Recovery contract](../accounting/phase-05-idempotency-and-recovery.md)

## 15. Atomic posting

The Prisma transaction binds verified company scope and invokes the gateway. The adapter verifies the persisted receipt with Decimal.js before commit. Sequence, journal, lines, account/profile flags, financial audit and outbox commit together.

## 16. PostgreSQL completeness and balance

A deferred constraint checks positive, equal base totals, at least two contiguous lines, and one audit and one outbox record. Individual checks enforce one positive side, valid numeric range and linked evidence. Direct owner-scoped negative tests prove incomplete, single-line and unbalanced writes fail.

## 17. Immutability

The runtime has no ledger write grants. Mutation and truncate triggers protect posted journals, lines, audit and outbox. A line guard rejects append attempts after finalisation and takes a header lock. Infrastructure owners retain trusted DDL authority, so these protections do not imply absolute tamper resistance.

## 18. Full reversals

The original profile and FX evidence are preserved. A second journal swaps every original posting effect and links line-by-line. A unique scoped index allows one full reversal. Reversal requires the original accounts to remain active and postable or an explicit remediation decision. [Reversal policy](../accounting/phase-05-reversal-policy.md)

## 19. Permissions and approvals

Company-scoped verified AAL2 and the existing journal permissions are enforced by the service. PostgreSQL checks the actor's active membership and permissions again. An independently issued exact-command approval receipt is required. The runtime has no approval issuance or direct posting-table privileges. Production receipt issuance and automated service principals are deferred.

## 20. Financial audit

The financial event retains actor, scope, action, immutable journal identity, approval reference, fingerprint, date through the journal and correlation. Rejected permissions use the existing security audit path and do not create successful financial audit records.

## 21. Transactional outbox

Posted and reversed events retain stable IDs, schema version, causation, correlation, payload and digest. They commit with the journal. The future worker relay will use at-least-once delivery and idempotent consumers. Phase 05 stores the events without dispatch.

## 22. Synthetic accounting scenarios

The disposable scenarios cover agency cash and credit ticket sales, wallet liability, airline deposit asset, BSP remittance, office rent, historical FX and exact full reversal. The examples do not establish actual company recognition or statutory policies. [Scenario coverage](../accounting/phase-05-scenario-coverage-matrix.md)

## 23. Concurrency evidence

Independent PostgreSQL sessions verified concurrent duplicate requests, distinct journal numbers, single full reversal, account status and eligibility changes, mapping replacement, policy replacement, period locking and reopening, and separate-company operation. Tests check configuration writers proceeding first and an in-flight posting holding its conflicting locks through commit.

## 24. Rollback and recovery evidence

An injected outbox failure rolled back new header, lines, number, receipt, audit, outbox and first-use flags. A reversal fault released its number and linkage. A real lock timeout left no journal. A simulated disconnect after the database committed triggered read-only reconciliation and returned the original receipt. PostgreSQL contained exactly one source-event journal. The adapter never issues a second write while commit remains uncertain.

## 25. Database security

Fresh PostgreSQL 17 replay under the restricted migrator verified all eleven hashes and Prisma parity, six new forced-RLS tables, scoped runtime access, function grants, denied unscoped and cross-company reads, and denied unsafe runtime writes. Runtime and migrator still use the existing limited roles. The database trusts the application-to-database identity boundary and separately verifies current scope membership and approval.

## 26. Full regression commands and counts

| Command                                                          | Exit | Evidence                                                               |
| ---------------------------------------------------------------- | ---: | ---------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                 |    0 | Workspace lockfile accepted                                            |
| `pnpm prisma:validate`                                           |    0 | Authoritative multi-file schema valid                                  |
| `pnpm typecheck`                                                 |    0 | All workspace packages passed                                          |
| `pnpm typecheck:root`                                            |    0 | Root integration and architecture types passed                         |
| `pnpm lint`                                                      |    0 | Full lint with a process-local 4 GiB Node heap                         |
| `pnpm format:check`                                              |    0 | Repository formatting passed                                           |
| `pnpm build`                                                     |    0 | All nine workspace build tasks passed                                  |
| `pnpm test`                                                      |    0 | 84 unit and nine architecture tests passed                             |
| `pnpm test:integration --maxWorkers=2 --disableConsoleIntercept` |    0 | 89 passed, including 24 Phase 05 cases and 11 test-target safety cases |

**Total 182 passed, zero failed and zero skipped.** The previous 145-test baseline is preserved. The older IAM and Phase 04 checks are scoped to their original table inventories and Migration 09. The backup rehearsal compared the restored catalog and data digests across all ERP schemas and all eleven history rows. The final credential scan and `git diff --check` passed.

## 27. Production container verification

Both production Dockerfiles built successfully as `travel-erp-phase05-api:local` and `travel-erp-phase05-worker:local`. The API image bundles the accounting engine, runs as a non-root user and excludes dev tools. Both embedded migration SHA-256 hashes match Section 6. In an isolated Docker network with a freshly migrated PostgreSQL 17 database, the production API returned HTTP 200 for both liveness and readiness. The production worker ran in offline smoke mode, registered seven queues and shut down with exit 0. Redis delivery remains outside this smoke.

## 28. Dependency security

`pnpm audit --prod` exited 0 with zero known advisories. `pnpm audit --audit-level=high` exited 0 with no high or critical findings. The broader dependency audit reported two moderate development transitive advisories in `glob` and `minimatch`. The workspace change reuses the pinned financial math and Zod libraries.

## 29. Initial measured performance

Seven sequential two- or three-line scenario posts against a warmed disposable PostgreSQL 17 container took 27.70–38.40 ms, with a median of 33.80 ms. Timing starts after fixture approval and includes application validation, checked SQL, independent exact-decimal verification and commit. The workload does not measure API transport, cross-network latency or production throughput.

## 30. Remaining technical risks

Exclusive COA acquisition serialises posting within a legal company. Production contention and throughput need representative measurement. The approved receipt issuer, automated service-principal workflow and worker relay need separately reviewed implementations before enabling their production use. Jurisdiction-specific numbering and override policies remain subject to approval. Development isolation does not prove production availability.

## 31. Outstanding professional accounting decisions

All `ACC-01`–`ACC-11` remain open. Genuine internal approval and qualified professional sign-off are required before actual company posting. [Accounting decision register](../accounting/phase-04-accounting-decision-register.md)

## 32. Proposed hosted migration plan

Review the exact migration set and take a fresh encrypted same-snapshot backup of the current nine-migration hosted Phase 04A database. Verify a full isolated restore before applying either migration. The Phase 03A archive is older than current hosted data. [Proposed migration plan](../database/phase-05-hosted-migration-plan.md)

## 33. Phase 06 prerequisites

Review the local changes and authorise the Phase 05 checkpoint, hosted deployment and Phase 06 separately as appropriate. Later journal management depends on a reviewed approval issuer, immutable ledger read models and clear reversal and period policies. Actual accounting remains independently gated.

## 34. Readiness verdict

| Area                         | State                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| Local accounting engine      | Implemented and verified locally                                                                       |
| Numerical integrity          | Verified in Decimal.js and PostgreSQL 17                                                               |
| Database financial integrity | Verified by restricted replay, constraints and direct SQL negatives                                    |
| Transaction atomicity        | Verified with outbox fault and rollback                                                                |
| Idempotency                  | Verified for duplicate, conflicting and committed-response replay                                      |
| Concurrency                  | Verified with independent PostgreSQL connections                                                       |
| Full reversal                | Verified with historical FX, uniqueness and rollback                                                   |
| Financial security           | Verified for company scope, MFA, permission, approval and restricted access                            |
| Hosted migration readiness   | Exact plan prepared for review. Hosted deployment awaits approval and an actual current backup restore |
| Actual company posting       | Blocked pending the approved issuance workflow and genuine sign-off on the open accounting decisions   |
