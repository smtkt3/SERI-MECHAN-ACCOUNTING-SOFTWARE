# Database Migration Workflow & Operations Runbook

> **Authoritative System:** Prisma Migrate (`prisma@7.10.1`, configured via `packages/database/prisma.config.ts`) owns all ERP schema evolution across the 12 approved logical schemas. No competing migration runner or out-of-band DDL is permitted.

---

## 1. Separation of Environment Bootstrap vs Application Migrations

| Responsibility                                                                                                                | Tool / Script                                                                                                                            | Executing Role                                                                  | Frequency                         |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------- |
| **Environment Bootstrap** (provision `erp_migrator`, `erp_app_runtime`, `PUBLIC` lockdown, optional local shadow DB)          | Local: `infrastructure/docker/postgres/init-roles.sql`<br>Hosted: [supabase-provisioning-runbook.md](./supabase-provisioning-runbook.md) | Bootstrap Admin (`postgres`)                                                    | Once per environment (idempotent) |
| **Application Schema Migrations** (12 ERP schemas, tables, constraints, indexes, RLS helpers/policies, scoped runtime grants) | `pnpm prisma:migrate:deploy` (`packages/database/prisma/migrations/`)                                                                    | Restricted non-superuser **`erp_migrator`** via `DIRECT_DATABASE_URL` (`:5432`) | Every approved release            |

---

## 2. Standard Migration Lifecycle

1. **Author Schema Changes:** Update `packages/database/prisma/models/<domain>.prisma` (create a new model file only when that phase begins; never create empty placeholder files).
2. **Validate Schema:** Run `pnpm prisma:validate` and `pnpm prisma:generate`.
3. **Create Versioned Migration (Local Disposable DB + Local Shadow DB ONLY):**
   - Naming format: `YYYYMMDDHHMMSS_phase<NN>_<concise_snake_summary>` (e.g., `20261128073000_phase02_init_schemas_and_platform`).
   - Always review generated `migration.sql` carefully; append custom PostgreSQL SQL for `CHECK` constraints, `ENABLE`/`FORCE ROW LEVEL SECURITY`, RLS policies, immutability triggers, and explicit per-table `erp_app_runtime` grants.
   - **Shadow Database Safety:** `SHADOW_DATABASE_URL` MUST point strictly to a disposable local PostgreSQL database (`localhost` / `127.0.0.1` — enforced by both `@erp/config` and `prisma.config.ts`). **NEVER** point `SHADOW_DATABASE_URL` at Supabase development, staging, or production.
4. **Verify Clean Replay & Zero Drift Locally:**
   ```powershell
   docker compose -f docker-compose.test.yml up -d --wait
   $env:DIRECT_DATABASE_URL = "postgresql://erp_migrator:local_dev_migrator_only@127.0.0.1:15433/travel_erp_test"
   pnpm prisma:migrate:deploy
   pnpm prisma:migrate:deploy          # Confirm idempotent no-op
   pnpm prisma:migrate:status          # Confirm up to date
   pnpm --filter @erp/database exec prisma migrate diff --config ./prisma.config.ts --from-config-datasource --to-schema ./prisma --exit-code
   ```
5. **Run Full Real-PostgreSQL Security & Integration Suite:** `pnpm test:integration` (must have `0` failed and `0` skipped tests).
6. **Code Review & Deployment Approval:**
   - Every migration touching financial tables, RLS policies, or role grants requires architectural/peer review before merge.
   - Staging and Production deployments require an explicit pre-migration backup snapshot (or verified PITR window) and explicit human release approval before running `pnpm prisma:migrate:deploy` from CI/CD or controlled release job.

---

## 3. Forbidden Migration Practices

- **NEVER** auto-run migrations inside `apps/api/src/main.ts` or `apps/worker/src/main.ts` on container startup.
- **NEVER** target Supavisor Transaction Pooler port `6543` with `DIRECT_DATABASE_URL` (blocked by `prisma.config.ts` and `@erp/config`).
- **NEVER** execute `prisma db push` against staging or production.
- **NEVER** execute `prisma migrate reset` against any shared or remote database.
- **NEVER** edit an already-applied `migration.sql` file in place after it has been applied to any shared environment (creates checksum mismatch in `_prisma_migrations`).

---

## 4. Drift Detection & Failed Migration Recovery (Forward-Fix Strategy)

- **Detect Drift:** Run `prisma migrate status` and `prisma migrate diff --from-config-datasource --to-schema ./prisma --exit-code` in CI and pre-release gates.
- **Failed Migration Recovery:**
  1. Halt application deployment immediately; do NOT run `migrate reset`.
  2. Inspect `public._prisma_migrations` (`started_at`, `finished_at`, `logs`) and PostgreSQL error logs.
  3. Check for explicit transaction boundaries and verify actual database state against the SQL and Prisma history. Phase 04 Migrations 06–08 lack explicit wrappers. Migration 09 explicitly wraps its data checks and DDL in one PostgreSQL transaction. A lost connection near commit still requires reconciliation.
  4. Resolve via `prisma migrate resolve --rolled-back <migration_name>` ONLY after confirming partial DDL is absent, fix the defect in a reviewed **forward-fix migration** (or repair before re-deploy if unapplied elsewhere), and re-run `prisma migrate deploy`.
  5. If catastrophic data-shape corruption occurred on staging/production, restore from the pre-migration snapshot / PITR timestamp per [backup-and-recovery.md](./backup-and-recovery.md) rather than attempting destructive manual table drops.
