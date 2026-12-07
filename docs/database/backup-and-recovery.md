# Database Backup, Disaster Recovery & Restore Verification Strategy

> **Honesty Boundary (Phase 02):** Local PostgreSQL 17 logical backup and clean restore (`pg_dump` -> `pg_restore` onto a fresh database) has been **executed and verified locally** in Phase 02. Hosted Supabase automated backups, Point-in-Time Recovery (PITR), off-site encrypted snapshots, and Supabase Storage object backups are **Planned** and MUST be verified via scheduled staging/production restore rehearsals prior to production cutover.

---

## 1. Environment Backup & Recovery Architecture

| Environment                                          | Backup Mechanism                                                                                                                                                                                    | Proposed RPO / RTO Targets                                                                                                   | Status                                |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| **Local Development**                                | Disposable Docker volume + reproducible Prisma migrations (`pnpm prisma:migrate:deploy`) + `pg_dump -Fc` rehearsal                                                                                  | Rebuildable in `< 2 minutes` from Git                                                                                        | **Verified Locally (Phase 02)**       |
| **Hosted Development (`travel-accounting-erp-dev`)** | Pre-migration encrypted logical `pg_dump` snapshots and verified isolated restores on the Free plan                                                                                                 | RPO `<= 24h` / RTO `<= 4h`                                                                                                   | **Hosted rehearsal pending approval** |
| **Staging & Production (Supabase Pro/Team+)**        | Supabase continuous WAL archiving + **Point-in-Time Recovery (PITR)** + independent scheduled encrypted logical `pg_dump` off-site archive (preserving Companies Act 2016 s245 >= 7-year retention) | Proposed Production Target: **`RPO <= 15 minutes`**, **`RTO <= 4 hours`** (subject to hosting tier confirmation & rehearsal) | **Planned (Pre-Staging Gate)**        |

---

## 2. Critical Separation: PostgreSQL Backups vs Supabase Storage Objects

- A PostgreSQL backup (`pg_dump` or Supabase PITR) preserves database schemas, tables, constraints, RLS policies, migration history (`public._prisma_migrations`), financial audit metadata, and SHA-256 document checksums — **it does NOT contain the binary files uploaded to private Supabase Storage buckets** (BSPlink raw statements, bank CSVs, supplier bills, receipts, payroll acknowledgements, Year-End Audit Packs).
- Production disaster recovery MUST pair PostgreSQL PITR/snapshots with **independent encrypted replication/backup of private Supabase Storage buckets**, verified against the SHA-256 checksums stored in PostgreSQL (`platform.documents`, Phase 03/12).

---

## 3. Environment-Specific Role Prerequisite on Restore

Because PostgreSQL `pg_dump` (single-database dump) captures database objects and `GRANT`/`CREATE POLICY` statements referencing cluster-level roles (`erp_migrator`, `erp_app_runtime`) but does **not** dump cluster-global `CREATE ROLE` passwords:

1. Provision cluster roles FIRST on the clean recovery PostgreSQL instance (`init-roles.sql` locally, or Section 2 of [supabase-provisioning-runbook.md](./supabase-provisioning-runbook.md) on hosted PostgreSQL).
2. Apply the destination database bootstrap for `public` and role access, then restore the application and migration-history archives with `pg_restore --exit-on-error` while preserving ownership and ACLs.
3. Verify schema ownership (`erp_migrator`), `public._prisma_migrations` continuity, `FORCE ROW LEVEL SECURITY` flags, row counts, and restricted `erp_app_runtime` isolation queries — plus Trial Balance tie-out (`SUM(base_debit) === SUM(base_credit)`) once Phase 05+ ledger tables activate!

---

## 4. Verified Phase 02 Local Backup & Restore Rehearsal

Executed against disposable `postgres:17-alpine` (`docker-compose.test.yml`):

1. Migrated `travel_erp_test` via `pnpm prisma:migrate:deploy` (`erp_migrator`) and seeded synthetic records via `pnpm db:seed:dev` (`erp_app_runtime`).
2. Created custom-format backup: `pg_dump -U postgres -Fc -f /tmp/phase02_backup.dump travel_erp_test` -> exit `0`.
3. Provisioned clean database `travel_erp_restored`, applied `init-roles.sql`, and restored: `pg_restore -U postgres -d travel_erp_restored --exit-on-error /tmp/phase02_backup.dump` -> exit `0`.
4. **Verified Post-Restore Integrity on `travel_erp_restored`:**
   - All `12` ERP logical schemas restored and owned by `erp_migrator`.
   - `2` applied rows preserved in `public._prisma_migrations`.
   - `2` tenants, `3` companies, `5` branches, `18` platform constraints, and `3` RLS policies restored intact.
   - Connected AS `erp_app_runtime` on `travel_erp_restored`: `0` companies visible without tenant context; setting `SET LOCAL app.current_tenant_id = ALPHA` returned strictly `2` companies and `4` branches.

---

## 5. Phase 04A Same-Snapshot Backup Rehearsal

Run the rehearsal with a local Docker engine and the integration configuration:

```powershell
pnpm exec vitest run --config vitest.integration.config.mts tests/integration/phase04a-financial-integrity.integration.test.ts -t 'restores all 12 ERP schemas'
```

The test starts disposable PostgreSQL 17, applies the full history under `erp_migrator`, and creates synthetic rows in multiple companies. A read-only repeatable-read transaction exports a snapshot used by two separate PostgreSQL 17 custom-format dumps. One selects the 12 ERP schemas. The other selects only `public._prisma_migrations`. The exporter remains open while both dumps run. The source and destination receive the same database bootstrap for the restricted roles and `public` schema ACL. On a separate server, provision the roles in that server before restoring. [PostgreSQL snapshot synchronization](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-SNAPSHOT-SYNCHRONIZATION)

The test checks both archive inventories, restores with `--exit-on-error` in an empty disposable database, compares per-table row counts and digests, and compares the catalog definitions, ownership and grants. It verifies forced RLS and no access to migration history under the restored application role. All nine restored migration checksums are reconciled to the repository files. The test deletes its two files inside the disposable container, which is removed by the test harness.

For a hosted deployment, follow the separate approved maintenance window, backup credentials, strict TLS, and protected archive/restore steps in the [hosted plan](./phase-04-hosted-migration-plan.md). The local rehearsal establishes procedure and verification coverage. Actual hosted data recovery remains pending a separately approved isolated restore of the hosted archives.

## 6. Accidental Migration & Audit Evidence Recovery

- **Accidental Migration:** Halt writes/deployments, capture current state, restore to pre-migration PITR timestamp or pre-migration snapshot in an isolated recovery project, validate data integrity and GL balance, then swap traffic or apply a reviewed forward-fix migration.
- **Encryption, Access Control & Portability:** All off-site logical dumps MUST be encrypted at rest (AES-256 / KMS) and in transit (TLS 1.3), accessible strictly to authorised SRE/DBA personnel with audit-logged retrieval, supporting tenant-scoped statutory data export (CSV/JSON/Year-End Audit Pack Folders A–G) without exposing other tenants.

## 7. Coupled private evidence and ERP restore

The Debugging 09 rehearsal uses the populated BSP integration fixture. It exercises data written through the API, the receiver and the private object adapter. The destination consists of a fresh PostgreSQL container and an empty authenticated loopback object server. Client-exported month-end ZIP files and reconciliation evidence remain with the user who exported them. The current application stores those working attachments in browser memory. They have no server-side object inventory.

To repeat locally, build the workspace first. Supply a cryptographically random 32-byte rehearsal key in a user-restricted key directory outside the checkout and outside the evidence directory. The evidence directory must also be outside the checkout. Keep the key file out of source control, logs and shared evidence. Use the existing isolated-fixture environment with all real connection and provider variables unset.

```powershell
$env:ERP_TEST_BSP_EVIDENCE = '1'
$env:ERP_TEST_RECOVERY = '1'
$env:ERP_RECOVERY_KEY_FILE = '<absolute protected test key file>'
$env:ERP_RECOVERY_EVIDENCE_DIR = '<absolute evidence directory>'
corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/phase08-ticketing.integration.test.ts -t 'receives owned BSP evidence'
```

The fixture stops its receiver, freezes new private uploads, checks for in-flight uploads, then exports one PostgreSQL repeatable-read snapshot. The two dumps and every source query share that snapshot. The frozen store yields its complete inventory, including any orphan. The verifier requires an exact one-to-one match of company-scoped content keys, byte lengths and SHA-256 values before sealing. An object arriving ahead of an uncommitted database record fails the capture. The uploader can resume after the immutable encrypted archive is saved.

Only authenticated AES-256-GCM ciphertext containing the two custom-format dumps, private object bytes, synthetic profile key and verification evidence reaches disk as backup material. The verifier reads the archive back and reloads the key from the key file. Wrong-key and modified-ciphertext controls must fail before restoration. The external JSON report contains synthetic witnesses, digests and timings. It contains no decryption key, raw object bytes or credentials. This bounded in-memory harness has a 64 MiB per-dump limit. Use streaming encrypted object archives for larger hosted captures.

To repeat restoration after the original fixture exits, keep the same independent key file and evidence directory, set `ERP_RECOVERY_REPLAY_ARCHIVE` to the checksum-named `.enc` filename and run `corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/private-archive-restore.integration.test.ts`. The verifier starts a fresh PostgreSQL cluster and private store for each invocation and writes a new report.

The report names the UTC cutoff, PostgreSQL snapshot, archive digest, source and runtime hashes, capture duration and restore-through-verification duration. Its catalog, table hashes, migration checksums and row-level controls compare independent source and destination reads. Company-scoped journals, allocations and operation IDs tie the restored payment to its original approval and journal. Database restart, session login and provider disaster recovery require their own checks.

## 8. Debugging 10 hosted recovery procedure

This is a procedure for a separately authorized hosted rehearsal. Assign one database operator, one independent key custodian and a finance reviewer. Record the permitted source and isolated destination project references, database major versions, bucket names, rehearsal window, rollback contact and required evidence retention. Block outbound live BSP, airline, payment, messaging and MyInvois delivery throughout the rehearsal. Use synthetic acceptance records.

1. **Prepare recovery credentials.** Provision a separate recovery principal with access to the encrypted archive store and to the approved key-unwrapping procedure. Generate a fresh data key for each capture. Keep its wrapped copy and wrapping-key version with the archive. Escrow the wrapping key or recoverable key backup under separate administrative control in another account or offline vault. Record where to recover each application profile-key version, database role credential, JWKS and issuer configuration, MFA and private-bucket configuration. Retrieve a disposable test key from a clean machine using the recovery identity, decrypt a signed-off test archive, then record the retrieval audit IDs. A copy on the operator's workstation alone cannot satisfy this check.
2. **Establish a common cutoff.** Drain financial API writes, importers, outbox delivery and object uploads in the authorized environment. Wait for in-flight requests, active write transactions and object transfers to finish. Record operator, UTC cutoff, database snapshot ID, ERP migration head and object-list cursor/version. Open one read-only repeatable-read connection using strict TLS and an authorized backup role able to read every ERP row. Keep the snapshot exporter open through both `pg_dump --snapshot` invocations and all metadata queries. Capture ERP-owned schemas, separate full Prisma history, restricted-role attributes and memberships, grants including column grants, default privileges, mapped configuration and document key versions. Scope all transfers to the authorized projects.
3. **Capture independent object copies.** Enumerate every page of each applicable private bucket and versioned prefix. From that same database snapshot, enumerate the full expected object keys by bucket, tenant, company, digest and size. Stream each object through SHA-256 verification and authenticated encryption directly into the independent archive. Compare both inventories, including objects present only on one side. Record missing, orphan or changed objects, investigate pending/failed attempts, then repeat the paired capture before releasing the write pause. Keep detached manifest signatures, ciphertext checksums, archive version IDs, key versions, cutoff, sign-offs and retrieval instructions. Perform a test read of the offsite replicas. Supabase database backups contain storage metadata and require a separate copy of the object contents. [Supabase database backups](https://supabase.com/docs/guides/platform/backups)
4. **Restore in isolation.** Start the duration clock. Use credentials recovered on an independent workstation to verify signatures, unwrap keys and authenticate the archive. Quarantine any failing archive. Provision an empty authorized recovery project with the same PostgreSQL major, validated TLS, restricted role/bootstrap rules and compatible ERP source. Provision destination-specific secrets and private buckets with reviewed storage policies. Restore the two authenticated dumps with `pg_restore --exit-on-error`, preserving ownership and grants. Restore immutable bytes under their original company-scoped keys. Independently list all destination objects, fetch their bytes and recheck exact hashes and sizes. Reject an unexpected pre-existing key or public bucket. Document retrieval and recreate settings for hosted Auth, storage, callbacks and API keys using the destination project. [Supabase migration and restore guidance](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
5. **Prove the restored cutoff.** Check all ERP table counts and sorted-row digests, migration filenames and checksums, catalog definitions, constraints, effective grants, forced RLS, restricted runtime behavior and two-company read isolation. Recompute journal balance, per-account cash/bank, dated AR and AP, receipt/supplier allocations, correction links, approvals, audit/outbox and committed operation outcomes from persisted rows. Read BSP feed, attempts, review commands, revisions, raw object links and durable receiver pause/backoff/lease state. Reopen a scoped synthetic encrypted profile and authenticated private object, exercise denial from the other company, and verify a fresh hosted login and MFA challenge. Resolve uncertain operations by original ID before any worker delivery resumes.
6. **Record the decision.** Record actual latest recoverable UTC cutoff, capture duration, isolated verified-restore duration, source/destination identities, post-cutoff gap, counts, missing items and finance sign-off. Quarantine failures and retain the source and immutable backup while remediating. Release the restored environment for synthetic acceptance only after independent review. Routing changes, credential rotation, production traffic and provider activation require an explicit cutover decision.
