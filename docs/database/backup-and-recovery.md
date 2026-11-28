# Database Backup, Disaster Recovery & Restore Verification Strategy

> **Honesty Boundary (Phase 02):** Local PostgreSQL 17 logical backup and clean restore (`pg_dump` -> `pg_restore` onto a fresh database) has been **executed and verified locally** in Phase 02. Hosted Supabase automated backups, Point-in-Time Recovery (PITR), off-site encrypted snapshots, and Supabase Storage object backups are **Planned** and MUST be verified via scheduled staging/production restore rehearsals prior to production cutover.

---

## 1. Environment Backup & Recovery Architecture

| Environment                                          | Backup Mechanism                                                                                                                                                                                    | Proposed RPO / RTO Targets                                                                                                   | Status                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Local Development**                                | Disposable Docker volume + reproducible Prisma migrations (`pnpm prisma:migrate:deploy`) + `pg_dump -Fc` rehearsal                                                                                  | Rebuildable in `< 2 minutes` from Git                                                                                        | **Verified Locally (Phase 02)** |
| **Hosted Development (`travel-accounting-erp-dev`)** | Supabase daily automated backups + pre-migration logical `pg_dump` snapshots                                                                                                                        | RPO `<= 24h` / RTO `<= 4h`                                                                                                   | **Planned (Unprovisioned)**     |
| **Staging & Production (Supabase Pro/Team+)**        | Supabase continuous WAL archiving + **Point-in-Time Recovery (PITR)** + independent scheduled encrypted logical `pg_dump` off-site archive (preserving Companies Act 2016 s245 >= 7-year retention) | Proposed Production Target: **`RPO <= 15 minutes`**, **`RTO <= 4 hours`** (subject to hosting tier confirmation & rehearsal) | **Planned (Pre-Staging Gate)**  |

---

## 2. Critical Separation: PostgreSQL Backups vs Supabase Storage Objects

- A PostgreSQL backup (`pg_dump` or Supabase PITR) preserves database schemas, tables, constraints, RLS policies, migration history (`public._prisma_migrations`), financial audit metadata, and SHA-256 document checksums — **it does NOT contain the binary files uploaded to private Supabase Storage buckets** (BSPlink raw statements, bank CSVs, supplier bills, receipts, payroll acknowledgements, Year-End Audit Packs).
- Production disaster recovery MUST pair PostgreSQL PITR/snapshots with **independent encrypted replication/backup of private Supabase Storage buckets**, verified against the SHA-256 checksums stored in PostgreSQL (`platform.documents`, Phase 03/12).

---

## 3. Environment-Specific Role Prerequisite on Restore

Because PostgreSQL `pg_dump` (single-database dump) captures database objects and `GRANT`/`CREATE POLICY` statements referencing cluster-level roles (`erp_migrator`, `erp_app_runtime`) but does **not** dump cluster-global `CREATE ROLE` passwords:

1. Provision cluster roles FIRST on the clean recovery PostgreSQL instance (`init-roles.sql` locally, or Section 2 of [supabase-provisioning-runbook.md](./supabase-provisioning-runbook.md) on hosted PostgreSQL).
2. Restore the database dump (`pg_restore --exit-on-error`).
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

## 5. Accidental Migration & Audit Evidence Recovery

- **Accidental Migration:** Halt writes/deployments, capture current state, restore to pre-migration PITR timestamp or pre-migration snapshot in an isolated recovery project, validate data integrity and GL balance, then swap traffic or apply a reviewed forward-fix migration.
- **Encryption, Access Control & Portability:** All off-site logical dumps MUST be encrypted at rest (AES-256 / KMS) and in transit (TLS 1.3), accessible strictly to authorised SRE/DBA personnel with audit-logged retrieval, supporting tenant-scoped statutory data export (CSV/JSON/Year-End Audit Pack Folders A–G) without exposing other tenants.
