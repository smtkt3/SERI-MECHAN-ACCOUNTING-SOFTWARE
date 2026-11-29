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
