# Codex handover report

**Date:** 29 November 2026 (Asia/Kuala_Lumpur)

**Verdict:** **CONDITIONAL PASS — Specific verification or remediation remains outstanding.**

## 1. Executive summary

Codex recovered the Phase 04A development context and independently reran the full local baseline. All **122 tests passed** with **zero failures and zero skips** in the final runs. Migration 08 matches its expected SHA-256. The working tree was preserved.

The prior agent reported ten Phase 04A findings (seven high and three medium, with zero critical findings), successful API/worker image builds, and five hosted migrations. The local functional baseline was independently rerun for this handover.

A separate disposable PostgreSQL check confirmed that changing the posting eligibility of an active account can leave its control and posting mappings active. Resolve this invariant before approving hosted deployment or relying on the mappings for Phase 05. The hosted runbook also required a backup correction and a verified restore remains pending. Hosted Supabase was outside this verification scope.

## 2. Repository root and access

The existing Windows checkout is `C:\Users\smtkt\Desktop\Seri Mechan Accounting`. The checkout and Git metadata were readable. Working-tree Git operations and local test commands ran with managed sandbox approval. The handover took place in the existing checkout.

## 3. Technology stack and installed versions

| Layer                           | Independently verified or observed locally                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Host and workspace              | Node.js 24.18.0, pnpm 12.21.0, Git 2.54.0.windows.1, TypeScript 6.0.3 strict, Turborepo 2.11.13                                        |
| HTTP and validation             | NestJS and Fastify adapter 12.6.3, Fastify 5.12.8, Nest Swagger 12.1.3, Zod 4.6.7                                                      |
| Persistence and exact math      | PostgreSQL 17.12 in the disposable check, Prisma CLI/client/pg adapter 7.10.1, `pg` 8.23.1, Decimal.js 10.6.0                          |
| Identity and observability      | Supabase JWT/JWKS architecture with `jose` 6.2.18, Pino 10.4.0, `nestjs-pino` 5.3.2, OpenTelemetry SDK 0.301.2                         |
| Worker                          | Independent NestJS worker, `ioredis` 6.1.0, local Redis `7-alpine` Compose profile, planned BullMQ processing and transactional outbox |
| Verification and infrastructure | Vitest 5.1.2, Testcontainers and its PostgreSQL module 12.2.2, Docker client/server 29.9.3, Compose 5.7.1                              |

The approved future stack also covers private Supabase Storage, Next.js App Router and the repository design system, with React Native/Expo for future mobile work. Those surfaces are later-phase work.

## 4. Permanent structural strategy

Use the pnpm/Turbo monorepo and modular monolith with domain, application, infrastructure and presentation boundaries and vertical use-case slices. Keep API contracts in `@erp/contracts`, use selective CQRS inside one PostgreSQL database, and use a separate worker with the transactional outbox for heavy or asynchronous work. The hierarchy is platform → tenant → legal company → branch and department. All eventual ledger posting routes through the central accounting engine. Feature-Sliced Design applies to the later Next.js App Router workspace. [Module boundaries](./module-boundaries.md) · [Accepted ADRs](./decisions/README.md)

## 5. Documentation and context recovery

Reviewed root governance, the four `.agents/rules/` files, README, relevant ADRs, the roadmap and 30-prompt crosswalk, requirements register, accounting/financial invariants, database/RLS/migration/backup/provisioning standards, IAM/RBAC/SoD, Phase 04 and 04A reports, the hosted plan, decision register, coverage matrix, and Phase 05 contract. No nested repository `AGENTS.md` was found outside ignored/generated dependencies.

The Master Blueprint V2 PDF and a separate 30-prompt source file were absent from the checkout. The repository retains the embedded roadmap/crosswalk and an itemised register with **40 workflows, 64 posting scenarios and 100 reports**. The register attributes them to Blueprint V2. The counts were checked locally and the original extraction could not be compared to the PDF. [Roadmap and crosswalk](./phase-01-implementation-plan.md#4-approved-multi-phase-roadmap-authoritative-sequence) · [Requirements register](../requirements/requirements-traceability-register.md)

Several earlier documents still quote 34-digit working precision, Phase 02 for the engine, older database object names/FX scales, or transaction-pooler runtime defaults. Use the current roadmap, Phase 04A source/contract and hosted runbook for these items. The policy register remains the source for decision scope, and the Prisma schema is the record of implemented names and types.

## 6. Current Git state

At takeover, `main` pointed to `03b7453f2895fe59da167cfaf279e38c687f5a43` (`feat(accounting): implement financial configuration, fiscal calendar and chart of accounts`). Prior checkpoints are `87b967c`, `9cd2f63`, `808eb07` and `095c270`. There were zero remotes and zero staged files. Phase 04A consisted of 15 modified tracked files and five untracked files, including Migration 08. The separate handover edits are documentation only.

## 7. Phase 04A working-tree assessment

Reviewed the changed contracts, application/repository changes, Prisma models, decimal utilities, tests and documentation. Path and high-confidence secret-pattern checks on the checkpoint candidates and local Git history found no matches. The candidates contained source, test fixtures and documentation. The review found no real customer data, confidential financial documents, generated dependencies or unrelated artifacts in the candidates. This was a targeted review. Ignored hosted environment files, certificates, `.tmp-deploy-*`, generated Prisma, build output and caches stay outside the checkpoint. `git diff --check HEAD` passed and all seven previously tracked migration files matched their HEAD blobs.

## 8. Existing functionality

| Area                             | Implemented scope                                                                                                                                                                                                                                                                                          |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foundation                       | NestJS/Fastify API and worker runtime, health/readiness, validated runtime config, structured logs and telemetry wiring                                                                                                                                                                                    |
| IAM and tenancy                  | Supabase JWT/JWKS authentication, membership resolution, invitations, tenant/company/branch/department administration, permission enforcement, MFA, segregation of duties and security audit                                                                                                               |
| Phase 04 financial configuration | Company financial profiles and policy approvals, financial years and accounting periods, currencies and FX approvals/conversion, COA and templates, CSV validation/import/export, control-account and posting mappings, document numbering policies and preview, financial dimensions, configuration audit |
| Deferred                         | Central posting engine, journal and GL persistence, sequence counters, transactional posting outbox, live FX feed, production chart of accounts, frontend and travel operations                                                                                                                            |

Phase 01–01C, 02, 03/03A and 04 are the prior completed phase checkpoints. Phase 04A hardening is implemented locally with the continuation gates in this report. Phase 05 is Prompt 07 in the roadmap and remains awaiting authorisation.

## 9. Local migration history

The real PostgreSQL suite replayed the restricted-role migration history and checked Prisma schema drift. The sequence is one migration tree covering 12 logical schemas in one database.

| #   | Migration directory                                        | Scope                                                   |
| --- | ---------------------------------------------------------- | ------------------------------------------------------- |
| 01  | `20261128073000_phase02_init_schemas_and_platform`         | ERP schemas and organisation baseline                   |
| 02  | `20261128073100_phase02_rls_helpers_and_grants`            | RLS and restricted access                               |
| 03  | `20261128090000_phase03_identity_org_rbac_audit`           | IAM, organisation, permissions and audit                |
| 04  | `20261128090100_phase03_identity_rls_helpers_and_grants`   | IAM RLS helpers and grants                              |
| 05  | `20261128110000_phase03a_iam_security_hardening`           | IAM hardening                                           |
| 06  | `20261129040000_phase04_financial_config_calendar_coa`     | 16 financial and audit tables plus reference data       |
| 07  | `20261129040100_phase04_financial_rls_triggers_and_grants` | Financial RLS, integrity triggers and restricted grants |
| 08  | `20261129040200_phase04a_financial_integrity_hardening`    | Forward-only financial integrity hardening              |

The local hashes for Migrations 01–05 match the values recorded in the previous hosted preflight. Remote migration history remains previously reported. [Hosted migration plan](../database/phase-04-hosted-migration-plan.md)

## 10. Migration 08 checksum and SQL review

`packages/database/prisma/migrations/20261129040200_phase04a_financial_integrity_hardening/migration.sql` independently hashed to `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4`, an exact match. The file follows 06 and 07. It adds `policy_payload` and `request_hash`, tightens approval metadata, locks financial anchors, aligns calendar/COA advisory locking, cascades account depth, and adds audit truncate protections. It uses built-in PostgreSQL operations and adds no grants or extensions. Existing files 01–07 were preserved.

## 11. Financial integrity assessment

| Finding                                    | Evidence and limits                                                                                                                                                                                                                                       |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB-01, mapping concurrency                 | The Phase 04A split-connection regression for account deactivation and mapping creation passed. The separately verified posting-eligibility gap below remains.                                                                                            |
| DB-02, approvals and anchors               | Regression passed for metadata, single active policy, non-overlap, locked base currency/timezone and approval workflow.                                                                                                                                   |
| DB-03, hierarchy                           | Phase 04/04A regressions passed for cycles, concurrent reparenting, descendant depth synchronisation and the eight-level bound.                                                                                                                           |
| DB-04, payload and audit                   | Policy payload and template hash columns are in SQL and Prisma. Tests passed for policy persistence, divergent idempotency reuse and both audit truncate protections.                                                                                     |
| DB-05 and DB-06, calendar                  | Shared per-company advisory lock and parent row locking were reviewed. The shrink-vs-period-insert regression and Phase 04 period generation/overlap cases passed.                                                                                        |
| APP-01, exact math                         | Isolated 80-digit working precision and the BigInt reference regression passed.                                                                                                                                                                           |
| APP-02, import and template requests       | SHA-256 request binding, CSV digest binding and concurrent confirmation cases passed. Template records with legacy null digests retain the existing compatibility path.                                                                                   |
| APP-03, approval and historical references | Profile professional approval reference and financial timezone protections were exercised. The FX regression verified the selected rate ID and the audit event's rate/policy context.                                                                     |
| APP-04, template                           | The SQL tuples and real PostgreSQL test both confirmed 89 accounts, 18 groups, 71 posting, 20 control candidates and three contra candidates. All 20 control purposes match the enum. The template is illustrative and remains professionally unapproved. |

**New finding, verified on disposable PostgreSQL 17.12.** A company-scoped `erp_app_runtime` transaction on all eight migrations accepted a change that removed both the posting and control flags from an active account. The resulting state was `account_status=active`, `is_posting_account=false`, `control_mapping_status=active`, and `posting_mapping_status=active`. The probe used synthetic data and rolled back. The normal account-update repository accepts both flag changes. Migration 08 checks active references when an account deactivates, while the mapping guards validate only when mappings are written. Existing regression cases cover deactivation alongside mapping creation. Extend the database-side checks to preserve the eligibility of accounts with active mappings and align the API's domain errors. Cover both mapping types and concurrent edits with a real PostgreSQL regression. Review the change as a forward-only remediation before selecting a release migration set. No remediation was implemented during the handover. [Account update repository](../../apps/api/src/modules/accounting/chart-of-accounts/infrastructure/prisma-chart-of-accounts.repository.ts) · [Migration 08](../../packages/database/prisma/migrations/20261129040200_phase04a_financial_integrity_hardening/migration.sql)

## 12. Actual local verification

| Command                          | Exit | Independent result                                                                                    |
| -------------------------------- | ---: | ----------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` |    0 | Existing lockfile accepted                                                                            |
| `pnpm prisma:validate`           |    0 | Prisma schema valid                                                                                   |
| `pnpm typecheck`                 |    0 | 14 of 14 tasks successful, zero cache hits on the fresh run                                           |
| `pnpm typecheck:root`            |    0 | Root source/test typecheck passed                                                                     |
| `pnpm lint`                      |    0 | Passed                                                                                                |
| `pnpm format:check`              |    0 | Passed before and after handover documentation                                                        |
| `pnpm build`                     |    0 | 8 of 8 tasks successful, zero cache hits on the fresh run                                             |
| `pnpm test`                      |    0 | 72 unit + 8 architecture tests passed, 0 failed, 0 skipped. Fresh run with zero Turbo cache hits      |
| `pnpm test:integration`          |    0 | 42 real PostgreSQL and API integration tests passed across seven suites, 0 failed, 0 skipped, 41.70 s |
| `pnpm audit --prod`              |    0 | 0 known production advisories returned                                                                |
| `pnpm audit --audit-level=high`  |    0 | 2 moderate, 0 high, 0 critical across the full tree                                                   |
| `git diff --check HEAD`          |    0 | Passed                                                                                                |

The first integration invocation recorded 42 skips because Docker was absent from PATH. After adding the installed Docker Desktop CLI to the verification process's PATH, all 42 ran and passed. Only the final run contributes to the **122 passed / 0 failed / 0 skipped** total. The separate account-mapping probe found the gap described above and is outside the 122-test baseline.

## 13. Database security assessment

Local security tests exercised restricted migration and runtime roles, forced RLS, tenant/company/branch isolation, denial for missing scope, transaction-local context, runtime grants, append-only audit protection, and shared Prisma/native SQL transactions. The source uses parameterised queries, composite-ownership foreign keys, explicit scope, and schema-specific grants. Authentication and API integration tests exercised JWKS, permissions, MFA and segregation of duties with synthetic identities. Live hosted catalog/ACL and Data API checks remain pending an authorised preflight. [Tenant isolation](../database/tenant-isolation-and-rls.md) · [RBAC and SoD](../security/rbac-permissions-and-sod-governance.md)

## 14. Dependency security

Registry results showed zero production findings and two moderate findings in the full dependency tree. The high-severity threshold passed. This is the registry advisory snapshot from the handover, independent of prior reports. The pre-existing Phase 04A Docker image build and production dependency hygiene evidence remains historical.

## 15. Local development environment

Docker Desktop ran through WSL in the `desktop-linux` context. Its user-installed Windows CLI was located under the local Docker Desktop program directory and added to the command process's PATH. The test and development Compose manifests resolve their expected services, including the optional Redis profile. The integration tests created disposable PostgreSQL containers and cleaned them up. Existing Phase 04A-tagged API and worker images were present. Repository builds were rerun and images were not rebuilt. The cached Redis 7 image responded PONG in an isolated local container (exit 0). The Compose profile was validated. Active BullMQ processing remains deferred.

Local test processes excluded inherited hosted URLs and Testcontainers overrides. The foundation suite also accepts an explicit `TEST_DATABASE_URL` which it uses for fixture bootstrap and schema cleanup. Keep this variable unset for standard runs and restrict it to disposable local instances if used. Hosted test entry points are separately gated. Development seed and shadow paths have independent local safety controls.

## 16. Hosted environment configuration

The approved target recorded in the prior preflight is development-only `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, Singapore, Free plan, PostgreSQL 17.12). Verified locally that `.env.hosted-dev`, `.env.hosted-dev.admin`, `.env.hosted-dev.testusers` and `.certs/` are present and Git-ignored. The runtime and migrator URLs use separate roles, the expected project/account suffix, Session Pooler port `5432`, and `sslmode=verify-full`. The configured CA file parses and its dates include the handover date. Connectivity, certificate verification over the wire, project settings, current role attributes, migration counts and backup privilege were outside this turn's allowed hosted scope.

## 17. Revised hosted deployment plan

| Order | Migration                                                  | Independently verified SHA-256                                     |
| ----- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| 06    | `20261129040000_phase04_financial_config_calendar_coa`     | `85c593f0467d1d11b80ba72094ea458e328456725c4cbfca7b4ea6622e97aba7` |
| 07    | `20261129040100_phase04_financial_rls_triggers_and_grants` | `ee591336d26e4c70c139b67c679fde3fe02ea2e7f556527270da25c5de3aa15a` |
| 08    | `20261129040200_phase04a_financial_integrity_hardening`    | `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4` |

This is the pending set from the handover. Release approval depends on the account-mapping remediation and its reviewed migration scope. The revised plan requires a fresh read-only preflight, quiesced writes, separate encrypted ERP-schema and migration-history snapshots outside the repository, a verified isolated restore, restricted execution, catalog/ACL checks, and approved synthetic smoke tests. The earlier single dump combined `--schema` and `--table`, which would select only the migration-history table and omit the ERP schemas. The earlier plan also assumed per-file automatic rollback despite no explicit `BEGIN`/`COMMIT` in these files. Recovery now requires catalog and migration-history reconciliation before acting. Expected incremental cost is USD 0 within the existing Free plan limits. [Revised hosted plan](../database/phase-04-hosted-migration-plan.md) · [PostgreSQL dump options](https://www.postgresql.org/docs/17/app-pgdump.html) · [Prisma transaction guidance](https://www.prisma.io/blog/prisma-migrate-dx-primitives) · [Supabase pricing](https://supabase.com/pricing)

## 18. Proposed Phase 04A checkpoint

Parent `03b7453f2895fe59da167cfaf279e38c687f5a43`. Proposed subject:

```text
fix(accounting): harden financial integrity and prepare hosted configuration deployment
```

The 20 incoming Phase 04A files are the checkpoint candidate. The requested handover report, status, AGENTS references and revised deployment runbook can be reviewed with that checkpoint. Before staging, recheck the exact file set, secrets/artifacts and migration hashes. Record the mapping finding as open if the checkpoint is explicitly approved as a preservation checkpoint. No stage, commit or push occurred.

## 19. Outstanding accounting decisions

All eleven decisions remain **open, Gate B**.

| ID     | Decision                                                                |
| ------ | ----------------------------------------------------------------------- |
| ACC-01 | Reporting framework, MPERS or MFRS                                      |
| ACC-02 | Statutory financial year-end and opening cutover                        |
| ACC-03 | Functional and presentation currencies                                  |
| ACC-04 | Production COA and legacy mapping                                       |
| ACC-05 | Statement classification and principal-versus-agent revenue recognition |
| ACC-06 | Mandatory control-account assignments                                   |
| ACC-07 | Close calendar, adjustment periods and backdating                       |
| ACC-08 | Numbering policy and compliance alignment                               |
| ACC-09 | Monetary and cash rounding                                              |
| ACC-10 | FX rate provenance, translation and revaluation                         |
| ACC-11 | Approval thresholds, authority and segregation of duties                |

Synthetic development, internal approval, technical readiness and professional sign-off are distinct gates. Keep real company posting blocked until required configuration and approvals are recorded. [Accounting decision register](../accounting/phase-04-accounting-decision-register.md)

## 20. Remaining technical and security risks

- **Verified, release-blocking:** A mapped account can lose posting eligibility while both mappings remain active. Add account-side protection and real PostgreSQL regression coverage before releasing the configuration.
- **Code review, requires a Phase 05 concurrency test:** The posting contract proposes `FOR KEY SHARE` for referenced accounts. PostgreSQL permits non-key updates through that lock, including ordinary eligibility/status updates. Use a conflicting lock or the shared COA protocol and test an eligibility change while posting. Period generation currently locks the parent year before its insert trigger takes the calendar lock. Reconcile lock order across generators, edits, posting and future year close before claiming deadlock-free behaviour. [PostgreSQL row-level locks](https://www.postgresql.org/docs/17/explicit-locking.html)
- **Hosted pending:** A recoverable backup and authorised hosted regression are outstanding. The existing gated hosted tests cover Phase 03A. Phase 04 smoke cases still need to be selected and run within the approved deployment.
- **Deferred:** Live FX feed, production rate/approval configuration, ledger-level idempotency and outbox, and transactional document numbering belong to later work.

## 21. Phase 05 prerequisites

The Phase 04 master-data foundation supports synthetic engine design, subject to the mapping defect and lock-contract clarification. Phase 05 remains gated by user approval.

| Contract area                     | Foundation and required next step                                                                                                                                                                                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Financial policy and anchors      | Use the approved profile and effective approved/superseded policy version, preserve its identity, and atomically mark first posting. Verify production approval and reference.                                                                                                          |
| Year, period and posting locks    | Resolve accounting date in the company timezone, validate the year and period status in the posting transaction, and prove close/reopen interactions and lock order. Require explicit authority and reason for soft-lock overrides.                                                     |
| COA, control and posting mappings | Validate company ownership, status, dates, currency and posting eligibility. Resolve active, effective-dated bindings and subledger identity. Preserve the mapping or rule used so later configuration edits cannot change historical evidence. Missing mandatory mappings fail closed. |
| Exact decimals and historical FX  | Reuse the isolated 80-digit arithmetic, currency minor-unit rounding and canonical strings. Record exact rate, rate ID, date, source and policy version. Confirm approved residual handling.                                                                                            |
| Dimensions and authorisation      | Reuse branch, department and dimension ownership validation, company scope, guards, RBAC, MFA and SoD. Reject cross-company values.                                                                                                                                                     |
| Transaction, audit and numbering  | Bind verified scope inside the Prisma transaction. Write immutable balanced journal effects, audit and outbox atomically. Design sequence counter allocation and enforce immutability and balance in PostgreSQL.                                                                        |
| Idempotency and uncertain commits | Enforce tenant/company source-event and key uniqueness, fingerprint the request and reconcile authoritative state before retrying an uncertain commit.                                                                                                                                  |
| Accounting inputs                 | Use synthetic policies for development. Require ACC-01–11 and proven configuration before actual company posting.                                                                                                                                                                       |

Preserve the approved PostgreSQL scales: money `NUMERIC(20,4)`, unit prices `NUMERIC(20,6)`, FX `NUMERIC(20,10)`, quantities `NUMERIC(18,6)` and rate fractions `NUMERIC(10,6)`. Use UTC system timestamps and distinct business/accounting dates. Keep booking, payment, ticketing, fulfilment, settlement, accounting recognition, refund, reconciliation and e-invoicing independent. Wallet top-ups and customer advances are liabilities, airline deposits are assets, and BSP and direct-airline payables use separate accounts. [Phase 05 contract](../accounting/phase-05-accounting-engine-contract.md)

## 22. Required user approvals

1. Approval to create the local Phase 04A Git checkpoint.
2. Approval for targeted financial-integrity remediation before final release selection, and explicit approval of the exact hosted migration set and its preflight, backup, deployment and smoke-test scope.
3. Separate approval to begin Phase 05.
4. Qualified Malaysian professional and internal governance sign-off for actual company choices and posting.

## 23. Final handover verdict

**CONDITIONAL PASS — Specific verification or remediation remains outstanding.** The baseline and handover context are independently verified. Hosted deployment is on hold pending resolution and re-verification of the active-mapping eligibility finding, validated recovery evidence and explicit approval. Phase 05 remains pending its separate gate.
