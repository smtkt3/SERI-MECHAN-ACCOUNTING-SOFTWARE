# Codex Phase 04A hosted deployment report

**Date** 29 November 2026 (Asia/Kuala_Lumpur)

**Status** Hosted development deployment and verification passed.

## 1. Executive summary

The approved development project advanced from Phase 03A to Phase 04A after the mandatory backup gate passed. The project owner reset the PostgreSQL administrator password after the pooler returned SQLSTATE `28P01`. The corrected administrator login passed strict TLS and read-privilege checks. The actual hosted database was captured in two encrypted archives and restored in an isolated PostgreSQL 17 container. The restricted migrator then applied only Migrations 06–09. All nine checksums and Prisma schema parity passed.

## 2. Local remediation checkpoints

- Preservation `768d85a4c0766c57e7956681fe33eda691d05b4a`
- Final remediation `d273c62bf337240ec057cdf523c6e82e78b6a4bf`

Both were verified in the local Git history. The checkout was clean at the start.

## 3. Hosted project and connection

Connected to `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, Singapore) via the approved Supavisor Session Pooler on port `5432`. The configured pooler host and project role suffix matched the approved target. Both `erp_migrator` and `erp_app_runtime` authenticated as their own roles to `postgres` on PostgreSQL 17.12, with `READ COMMITTED` and TLS 1.3. Certificate authority and hostname validation succeeded. The billing plan is recorded as Free in the provisioning baseline.

The dashboard confirmed the approved project name, project reference and Singapore region on resume. During the original preflight, the database measured 13,309,619 bytes. PostgreSQL showed eight database backends and a 60-connection server limit in the latest sample. The ERP tables had zero write locks in that sample. The activity and snapshot checks were repeated immediately before deployment.

## 4. Pre-deployment migration history

Prisma migration status reported exactly Migrations 06–09 pending. Exit 1 was the expected pending-migration result. The hosted history contained five finished rows, with no failed or rolled-back rows. A read-only Prisma diff against the Phase 03A schema from `87b967c` exited 0 with no differences.

| Migration directory                                      | SHA-256 matched the local file                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| `20261128073000_phase02_init_schemas_and_platform`       | `4249ed95b6ce9a7f46998ffaf7e64fe0e4da8103c6822f5166dae7b9d53925c4` |
| `20261128073100_phase02_rls_helpers_and_grants`          | `29b0f2167809596f5d4a29513bed5f82584c9bb4cc24603bea99deb45cb36a06` |
| `20261128090000_phase03_identity_org_rbac_audit`         | `3b616f6d165b00e0ca031c12356194c2bf7960a662891ff29ad1974d89823e31` |
| `20261128090100_phase03_identity_rls_helpers_and_grants` | `e6661b67282d0b3861b2136ec9a06a2007dc0cb20383f55a27a94848b9909f91` |
| `20261128110000_phase03a_iam_security_hardening`         | `3835444574e2d0c5f477cd5f697fcd621f6772b23708284018a93926a3c658a6` |

## 5. Approved migration checksum verification

All four files are named `migration.sql` inside the listed directory under `packages/database/prisma/migrations/`.

| #   | Directory                                                       | Verified SHA-256                                                   |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| 06  | `20261129040000_phase04_financial_config_calendar_coa`          | `85c593f0467d1d11b80ba72094ea458e328456725c4cbfca7b4ea6622e97aba7` |
| 07  | `20261129040100_phase04_financial_rls_triggers_and_grants`      | `ee591336d26e4c70c139b67c679fde3fe02ea2e7f556527270da25c5de3aa15a` |
| 08  | `20261129040200_phase04a_financial_integrity_hardening`         | `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4` |
| 09  | `20261129040300_phase04a_mapped_account_and_calendar_integrity` | `59e49b0d3876edba66551e17e63bb31cb29d49acc93937b28de5c51b1b63dc27` |

Migration 06 adds financial and audit tables and seed catalogs. Migration 07 installs forced RLS, validation triggers and scoped runtime grants. Migration 08 tightens financial validation, audit protections and lock handling. Migration 09 validates existing data and takes explicit locks on five tables inside a transaction with bounded waits. Migrations 06–08 have no explicit wrapper. The plan requires catalog and migration-history reconciliation for a failed or uncertain operation.

## 6. Hosted backup inventory

The project owner completed the approved reset. The replacement was verified over TLS 1.3 with hostname and certificate verification, against the existing `postgres` role in the approved Session Pooler. The read-only session verified effective access to all 15 ERP application tables and Prisma history with `row_security=off`. The Git-ignored `BACKUP_DATABASE_URL` entry was updated in the owner-and-SYSTEM protected administrator configuration. The separate runtime and migrator logins also remained usable.

At capture, zero other ERP or administrative transactions were active and zero ERP write locks were observed. PostgreSQL 17 `pg_dump` used the same exported read-only `REPEATABLE READ` snapshot for both custom archives. Before deploying, per-table digests and the five migration checksums were checked again against the live database.

| Encrypted file               | Custom archive bytes | Restore entries | Encrypted SHA-256                                                  |
| ---------------------------- | -------------------: | --------------: | ------------------------------------------------------------------ |
| `erp-schemas.dump.aesgcm`    |              166,075 |             250 | `802a335e71067dd3f2f6478d5350aaf1cdeab5933d55bba0d3a9fe9cb67fc9c0` |
| `prisma-history.dump.aesgcm` |                3,523 |               3 | `19077283bf96f1fd81fe60d477ab33234c4f5653262fdc1e9f6e6519e1abcce2` |

The outside-repository retention directory is user- and SYSTEM-restricted. The archives use AES-256-GCM with a unique nonce per file and the filename as associated data. Keep both files with `archive-key.dpapi` and `verified-backup.json` under the restoring Windows profile. The wrapped key uses Windows DPAPI CurrentUser. The manifest records plaintext archive checksums separately from ciphertext checksums.

The archive layout is an eight-byte `ERP04A01` header, 12-byte nonce, 16-byte authentication tag and ciphertext. During recovery, unwrap the key with the original Windows profile, authenticate and decrypt each archive, and verify the plaintext checksum in the manifest before streaming to `pg_restore`. The backup covers the 12 ERP schemas and `public._prisma_migrations`. Supabase Auth and Storage require separate recovery procedures. [Hosted backup procedure](../database/phase-04-hosted-migration-plan.md#4-secure-pre-migration-backup) · [PostgreSQL 17 pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)

## 7. Actual hosted backup restoration

A fresh disposable PostgreSQL 17 container with networking disabled received the decrypted archives through stdin. Local bootstrap created the restricted ERP roles and the provider role references needed to restore original ownership and ACLs. Both archives restored with `pg_restore --exit-on-error --single-transaction`.

The restore matched all 12 schemas, 15 ERP tables, five migration-history rows and 561 catalog definitions and grant entries. Every restored table matched its source row count and SHA-256 row digest. The restricted runtime returned zero tenants without scope, saw the intended tenant in two tenant scopes, saw the intended company in two company scopes, and was denied access to Prisma migration history. The restore container and dump helper were removed after verification.

## 8. Deployment results by migration

The restricted `erp_migrator` ran Prisma `migrate deploy` once. The command exited 0 and reported exactly the four approved migrations.

| Migration | Hosted result                                                              |
| --------- | -------------------------------------------------------------------------- |
| 06        | Applied. Financial configuration, fiscal calendar, COA, and seed catalogs. |
| 07        | Applied. Forced RLS, constraints, triggers, and grants.                    |
| 08        | Applied. Financial integrity and audit protections.                        |
| 09        | Applied. Mapped-account eligibility and calendar integrity.                |

All nine finished history rows match the local migration checksums. Prisma `migrate status` and `migrate diff --from-config-datasource --to-schema ./prisma --exit-code` both exited 0.

## 9. Hosted schema and table counts

The hosted database has 12 ERP schemas and 31 application tables. Verified seed counts are 14 currencies, 89 illustrative accounts (18 groups and 71 posting accounts), 20 control-account candidates, three contra-account candidates, 65 permission definitions and 15 active protected system role templates. The catalog inventory includes 162 constraints, 112 indexes, 35 functions, 24 enabled user triggers and 72 RLS policies. All 21 named Phase 04 financial triggers and all 16 corresponding functions were present.

## 10. Ownership and effective privileges

The restricted migrator owns all 12 ERP schemas and 31 application tables. The runtime role has zero schema `CREATE` and no direct access to `platform.external_identities` or migration history. All 16 Phase 04 runtime privilege sets matched the approved grants. This includes SELECT-only global reference tables and SELECT/INSERT-only configuration audit and template-application histories. Neither public application role has use of the ERP schemas or direct access to ERP tables.

## 11. Hosted RLS and Data API

Twenty-seven application tables have enabled and forced RLS. The scoped Phase 04 tables have read policies. Fresh Data API profile checks with the publishable key returned HTTP 406 / `PGRST106` for each of the 12 ERP schemas. The two existing Phase 03A hosted security smoke tests passed, including Auth JWKS and restricted runtime checks.

## 12. Hosted financial configuration smoke tests

NestJS ran locally with the hosted development runtime role, real Supabase-issued JWTs validated against the hosted JWKS, and MFA enforcement enabled. The approved Alpha MYR company was the only target for financial fixture writes. All scenarios below passed.

| Scenario                             | Observed hosted result                                                                                                                                                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Financial profile and draft policy   | Draft saved and submitted for independent review. The controller was denied approval. Professional approval remained unapproved.                                                                                                          |
| Fiscal calendar                      | A synthetic leap-year fiscal year generated 12 monthly periods and one adjustment period. Repeating generation returned the same 13 periods.                                                                                              |
| Chart of accounts                    | Previewed 89 illustrative accounts and applied them once. Replaying the idempotency key returned the recorded result without duplication. The hierarchy returned nested groups.                                                           |
| Control and posting configuration    | Used active mappings to test eligibility. Audited control deactivation and posting replacement were accepted.                                                                                                                             |
| Historical FX                        | Stored a synthetic decimal string exactly as `4.4250000000`. The draft observation was unavailable for conversion.                                                                                                                        |
| Readiness and numbering              | Readiness blocked future posting without professional approval. Two previews returned the same number without consuming a sequence.                                                                                                       |
| Financial audit                      | The API returned profile and policy audit events. PostgreSQL recorded the prior and replacement account IDs.                                                                                                                              |
| Permission and MFA                   | The base tenant admin lacked financial write permission. With the temporary finance role, AAL1 returned `MFA_ASSURANCE_REQUIRED` and an AAL2 JWT performed the approved company writes.                                                   |
| Tenant, company and branch isolation | The wrong tenant and the branch auditor's unauthorised company were denied. The branch auditor could read the authorised profile. Branch-to-company writes were denied even with AAL2. The separate Alpha SGD profile remained unchanged. |

## 13. Hosted account eligibility smoke tests

The API returned HTTP 409 `MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT` for removal of required posting or control eligibility and for deactivation while the account had active mappings. Restricted SQL rejected an incompatible classification and both invalid eligibility changes with SQLSTATE `23514`. Deactivating the control mapping alone kept the posting guard in force. Replacing the remaining posting mapping allowed the original account to become a group. The posting fixture was then deactivated through the audited API.

## 14. Hosted transaction integrity

Snapshots before and after failed operations matched for the account, its mappings and the audit count. A two-item mapping request with an incompatible second item returned HTTP 422. PostgreSQL confirmed that the first item's account promotion, mapping and audit write rolled back together. A branch-scoped runtime SQL write affected zero company profile rows, and a company-scoped read returned zero records from the other company's accounts. Runtime audit UPDATE/DELETE and global reference UPDATE probes returned SQLSTATE `42501`. Catalog checks verified the enabled audit UPDATE/DELETE and TRUNCATE protections, valid indexes and validated constraints. Concurrency and fault-injection coverage remains in the disposable local suites.

## 15. Synthetic fixture cleanup and retention

The smoke used only the existing synthetic organisations and identities. A temporary TOTP factor and a company-scoped assignment of the existing finance controller role provided a real AAL2 session and limited write access in the Alpha MYR fixture. An initial smoke setup check used the wrong field for the returned assignment ID. That attempt removed its assignment and factor before any financial fixtures were written. The successful run checked the exact assignment ID, then removed its temporary assignment and factor and matched the original role assignment IDs and MFA state.

The approved Alpha MYR fixture retains a draft/pending-review policy, the 2024 fiscal year and 13 periods, the 89 illustrative COA entries and three test accounts, company currency and draft FX settings, a numbering policy and their audit events. Both mapping fixtures are inactive. Only the synthetic fixture changed and all financial audit events were preserved. The marker used in the smoke run is `phase04a-hosted-29nov26`.

## 16. Local regression verification

`pnpm prisma:validate` exited 0. An uncached `pnpm test` exited 0 with 72 unit and eight architecture tests. `pnpm test:integration` exited 0 with 65 passing tests, including 54 real PostgreSQL/API and 11 test-target safety cases. The total was **145 passed, zero failed and zero skipped**. `pnpm audit --prod` exited 0 with zero known advisories. The hosted run changed no product source, dependencies, container configuration or migration bytes. The previous Docker API and worker smoke evidence remains applicable.

## 17. Provider costs

The deployment added no paid services. Account charges were not independently retrieved. The published Free plan includes 500 MB per project and excludes automatic backups and PITR. [Supabase pricing](https://supabase.com/pricing)

## 18. Risks and remaining gates

The pre-deployment archives recover the ERP data and Prisma history at the Phase 03A snapshot boundary. Recovery depends on the two archives, the encrypted key and access to the original Windows user profile. The approved plan requires a separate review for any hosted recovery operation. All actual company accounting decisions `ACC-01`–`ACC-11` require qualified professional and internal sign-off. Phase 05 requires separate user approval.

## 19. Final local deployment checkpoint

The local documentation checkpoint records the recovery, exact migration set, hosted security and synthetic financial results. The local implementation checkpoint remains `d273c62bf337240ec057cdf523c6e82e78b6a4bf`. The migration files remain byte-for-byte identical to that checkpoint.

## 20. Readiness verdicts

| Area                                | Verdict                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Hosted backup and recovery          | **Passed.** Both encrypted archives were restored and reconciled.                                           |
| Hosted migration integrity          | **Passed.** Nine applied checksums match. No Prisma schema diff.                                            |
| Hosted financial configuration      | **Passed.** Existing synthetic users verified configuration, mapping protections, and transaction rollback. |
| Hosted database security            | **Passed.** Scoped runtime privileges, audit protection, MFA, RLS, and ERP Data API denial verified.        |
| Local regression                    | **Passed.** 145-test baseline preserved.                                                                    |
| Phase 05 technical readiness        | **Phase 04A hosted gate passed.** Phase 05 awaits separate authorisation.                                   |
| Actual company accounting readiness | **Pending professional and internal sign-off.** All eleven decisions `ACC-01`–`ACC-11` remain open.         |
