# Phase 05B hosted development deployment

**29 November 2026, Asia/Kuala_Lumpur**

Migrations 10–12 were deployed to the Singapore Supabase development project `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`). The approved Phase 05A release is `7661ad214d69187c7f5869e530c80b50a25083df`. The deployment began at 18:11:33 and the migration command exited successfully at 18:11:37. Hosted posting remains unavailable. The unrelated school project was outside the operation.

## Release and preflight

The report's release SHA, starting HEAD, working tree, migration inventory, and API image agreed. Migrations 01–09 matched their Phase 04A Git bytes, all 12 matched the pinned release, and all 12 embedded hashes matched the checked-out SQL. The release image was `travel-erp-phase05a-api:local` (`sha256:957f7234444499d6323e82c2eb31788c536e5d6f4baab785e82c0658d543379c`). Product source, migrations, dependencies and artifacts kept the verified 187-test Phase 05A evidence (84 unit, 9 architecture, 94 integration, zero failures or skips). [Phase 05A review](./phase-05a-release-review.md)

Read-only sessions confirmed PostgreSQL 17.12 and the project-scoped Session Pooler on port 5432 with CA and hostname verification and TLS 1.3. Each session authenticated as its intended role (`erp_app_runtime`, `erp_migrator` and `postgres` for backup). Both ERP roles remained restricted with zero role memberships. The live database measured 15,259,315 bytes. Initial sampling showed 10 client backends against 60 configured connections. The backup and immediate pre-DDL checks found zero competing transactions and zero ERP write locks. No running local API or worker was found for this project. The read-only Prisma diff against the Phase 04A schema was clean, and the migration status listed exactly 10–12 pending.

## Fresh encrypted backup and restored evidence

The protected artifact is `SeriMechan-ERP-Phase05B-backup-5236c057457a4c7c` under the operator's Windows Local AppData. A read-only repeatable-read transaction exported the live Phase 04A snapshot at 18:10:09 and stayed open for both PostgreSQL 17.12 custom dumps. The existing backup role captured the 12 ERP schemas and `public._prisma_migrations` with full row visibility. Coverage excludes Supabase Auth, Storage metadata and objects, other provider schemas, and cluster role passwords.

| Encrypted archive            |   Bytes | Restore entries | Ciphertext SHA-256                                                 |
| ---------------------------- | ------: | --------------: | ------------------------------------------------------------------ |
| `erp-schemas.dump.aesgcm`    | 338,197 |             508 | `8ade82afa965cba9fa95be7526fd7291ee35a5db48854aec592caa8712efaeb5` |
| `prisma-history.dump.aesgcm` |   3,947 |               3 | `d59d218abe478211083d3085fc4326b02adda241290cd518a51084bf05d34f54` |

The directory grants access only to the restoring Windows user and SYSTEM. Recovery uses both archives and `archive-key.dpapi` under the original Windows user profile. That file contains the raw Windows DPAPI CurrentUser-wrapped key. Unwrap it before authenticating and decrypting the AES-256-GCM archives. Each has an eight-byte `ERP04A01` header, 12-byte nonce, 16-byte tag, and ciphertext. Associated data is the plaintext archive filename. Check the ciphertext and plaintext hashes in `verified-backup.json` and stream plaintext to `pg_restore` after provisioning the destination roles. Earlier captures stopped before encrypted retention when the local ACL verification command failed. The successful capture checked the same ACL through Windows and then verified recovery from the retained bytes.

Restore verification finished at 18:10:30. Both archives were decrypted and restored into network-isolated PostgreSQL 17.12 with original ownership and ACLs, using `pg_restore --exit-on-error --single-transaction`. The restore matched 12 ERP schemas, 31 application tables, nine Prisma history rows, every per-table row count and SHA-256 digest, and 1,831 catalog entries. The backup data-manifest SHA-256 was `abfceaeec38cb252e7bbd729da4b4c5478fb9511e9c219ce4115ab1d1769ae04`. The restricted runtime saw zero companies without scope and the correct company count with a valid tenant scope. The restored catalog matched an independent restricted replay through Migration 09. The restored database then rehearsed 10–12 under the restricted migrator to create the 2,284-entry reference catalog used for final verification.

## Migration history and catalog

Just before deployment, the live ERP data, migration history and catalog again matched the restored backup. `pnpm prisma:migrate:deploy` ran once under `erp_migrator`. The three unchanged SQL files used their eight-second lock timeout and 60-second statement timeout. Prisma reported exactly 10–12 applied in order. No migration was interrupted, failed or marked rolled back. Post-deployment `pnpm prisma:migrate:status` and `prisma migrate diff --from-config-datasource --to-schema ./prisma --exit-code` both exited 0.

All 12 history entries finished with one applied step and the exact checksums below. Times are on 29 November in Asia/Kuala_Lumpur.

| Order | Migration                                                       | SHA-256                                                            | Finished at  |
| ----- | --------------------------------------------------------------- | ------------------------------------------------------------------ | ------------ |
| 01    | `20261128073000_phase02_init_schemas_and_platform`              | `4249ed95b6ce9a7f46998ffaf7e64fe0e4da8103c6822f5166dae7b9d53925c4` | 10:28:59.282 |
| 02    | `20261128073100_phase02_rls_helpers_and_grants`                 | `29b0f2167809596f5d4a29513bed5f82584c9bb4cc24603bea99deb45cb36a06` | 10:28:59.445 |
| 03    | `20261128090000_phase03_identity_org_rbac_audit`                | `3b616f6d165b00e0ca031c12356194c2bf7960a662891ff29ad1974d89823e31` | 10:29:00.854 |
| 04    | `20261128090100_phase03_identity_rls_helpers_and_grants`        | `e6661b67282d0b3861b2136ec9a06a2007dc0cb20383f55a27a94848b9909f91` | 10:29:01.109 |
| 05    | `20261128110000_phase03a_iam_security_hardening`                | `3835444574e2d0c5f477cd5f697fcd621f6772b23708284018a93926a3c658a6` | 10:29:01.240 |
| 06    | `20261129040000_phase04_financial_config_calendar_coa`          | `85c593f0467d1d11b80ba72094ea458e328456725c4cbfca7b4ea6622e97aba7` | 16:24:08.793 |
| 07    | `20261129040100_phase04_financial_rls_triggers_and_grants`      | `ee591336d26e4c70c139b67c679fde3fe02ea2e7f556527270da25c5de3aa15a` | 16:24:08.980 |
| 08    | `20261129040200_phase04a_financial_integrity_hardening`         | `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4` | 16:24:09.138 |
| 09    | `20261129040300_phase04a_mapped_account_and_calendar_integrity` | `59e49b0d3876edba66551e17e63bb31cb29d49acc93937b28de5c51b1b63dc27` | 16:24:09.252 |
| 10    | `20261129050000_phase05_journal_and_posting_evidence`           | `883cf6a94f2798672adb380653420bcfaa31b95df32c66d882ab7db4548259b9` | 18:11:36.207 |
| 11    | `20261129050100_phase05_posting_integrity_and_gateway`          | `c387b2e8ece436e682d2682a98db033efd25e55b893e9a593a88457ab5876d5e` | 18:11:36.641 |
| 12    | `20261129050200_phase05a_bind_approved_effect_and_evidence`     | `ce445ac328c4e91e3b93053f24c72f4beeb7d1f312a50dcbf34bb819f6ab5dd6` | 18:11:36.980 |

The live catalog matched all 2,284 entries in the restored release reference, including function bodies, gateway ownership and fixed search paths, constraint and trigger states, and effective privileges. The database has 12 ERP schemas and 37 application tables. All six new tables have forced RLS, for 33 forced-RLS tables overall. The comparison covered the owner-only effect digest and deferred journal-evidence check from Migration 12, runtime execution of the reviewed gateways, and absence of public API grants. Runtime retains the reviewed scoped reads for journal headers, lines and posting audit. It has no direct receipt access or ledger or outbox write grants. Thirty existing application tables matched the pre-deployment digests. The other table, `platform.permissions`, matched after excluding the four planned journal permission descriptions.

## Hosted smoke and side effects

The pinned release image ran locally in-process with no published port. Smoke verification finished at 18:13:48. It used the hosted runtime role, real Supabase JWTs verified against ES256 JWKS, and enforced MFA. Existing synthetic admin and auditor sign-ins each returned a verified AAL1 session. Both scoped `/api/v1/me` requests succeeded, and both smoke sessions were closed with HTTP 204. The 24 anonymous and authenticated ERP-schema Data API probes returned HTTP 406 / `PGRST106`.

| Check                                            | Result                                                                                                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local API with hosted database                   | Liveness and database readiness returned HTTP 200.                                                                                                                                                            |
| Missing session, other tenant, and other company | `AUTHENTICATION_REQUIRED` (401), `UNAUTHORISED_TENANT_SCOPE` (403), and `UNAUTHORISED_COMPANY_SCOPE` (403).                                                                                                   |
| Command without approval ID                      | The existing internal use case rejected it with `INVALID_POSTING_COMMAND` (422).                                                                                                                              |
| Command with an unissued approval ID             | The admin's request stopped at `INSUFFICIENT_PERMISSIONS` (403). Receipt validation in the gateway was not reached.                                                                                           |
| Branch-scoped posting invocation                 | The internal use case returned `INSUFFICIENT_SCOPE` (403).                                                                                                                                                    |
| Company financial readiness                      | The existing endpoint returned HTTP 200 with blocking internal and professional approvals, open fiscal calendar, and required control accounts. The posting gateway's separate profile guard was not reached. |
| Direct runtime access                            | Eleven live PostgreSQL probes returned `42501` for prohibited journal, line, numbering, receipt, posting audit and outbox operations.                                                                         |

The existing synthetic identities provided AAL1 only and the company-scoped admin lacked journal posting permission. The deeper receipt and profile gates and positive hosted posting were therefore outside the smoke coverage. Local Phase 05A tests cover those controls. Hosted row-level isolation evidence for the empty ledger comes from catalog and privilege checks. Populated ledger behaviour was verified locally.

Before and after smoke, the six new tables remained empty, including numbering counters and approval receipts. All existing business and configuration digests were unchanged, including first-use and approval state. The ERP retained five expected security audit denials under marker `phase05b-dc98b9bad98045d1`. They record one unauthenticated request, two scope denials, one posting permission denial, and one posting scope denial. Earlier security events matched their prior digest. No financial posting audit, outbox event, journal, or journal line was recorded by the checks.

## Readiness verdicts

| Area                                          | Verdict                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Fresh backup and actual restore               | Passed. The retained encrypted live Phase 04A archives restored and matched data, history and catalog.                   |
| Hosted migration deployment                   | Passed. Migrations 10–12 applied once and all 12 checksums matched.                                                      |
| Hosted database integrity and access controls | Passed the catalog, direct privilege and Data API checks.                                                                |
| Hosted application connectivity               | Passed with the reviewed image, hosted PostgreSQL, and real JWT sign-ins.                                                |
| Hosted fail-closed accounting                 | Passed the observed application and database denials. Gateway receipt and profile enforcement remain locally verified.   |
| Positive posting and reversal locally         | Verified by the Phase 05A release, including concurrent posting and uncertain-commit recovery.                           |
| Positive hosted posting                       | Not exercised. No genuine approval issuer and no authorised AAL2 posting identity were available.                        |
| Actual company posting                        | Blocked. All ACC-01–ACC-11 decisions are open. Genuine issuance, service principals and outbox delivery remain deferred. |
| Phase 06 technical readiness                  | The verified Phase 05B checkpoint supports starting local Phase 06 when authorised.                                      |

The documentation checkpoint is the commit containing this report. Retrieve it with `git log -1 --format=%H -- docs/architecture/phase-05b-hosted-deployment-report.md`. [Hosted deployment plan](../database/phase-05-hosted-migration-plan.md)
