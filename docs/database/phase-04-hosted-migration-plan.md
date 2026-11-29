# Phase 04 / 04A Hosted Supabase Migration Deployment Plan (`travel-accounting-erp-dev`)

> **Deployment Status:** **Held pending local account-mapping remediation, backup and restore verification, and explicit approval of the exact migration set.**
> **Why Execution Paused:** The prior Phase 04A authorisation covered deploying unchanged Migrations `06` and `07` only. The independent Phase 04A financial integrity audit identified **6 material PostgreSQL concurrency, constraint, hierarchy, and audit defects (`DB-01`–`DB-06`)**, remediated via a new forward-only **Migration `08`** (`20261129040200_phase04a_financial_integrity_hardening`) while preserving Migrations `01`–`07` completely untouched. Per Section 14, any additional migration requires separate explicit user approval prior to remote execution.
> **Target Development Project ONLY:** `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, Region: `ap-southeast-1`, PostgreSQL `17.12`, Plan: Free).
> **Strict Project Isolation:** `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`) and any other unrelated projects will NEVER be accessed or modified.

---

## 1. Previously Reported Read-Only Hosted Preflight (`pnipvspmywinnbnwzhkf`)

The previous Phase 04A report recorded a read-only connection against `travel-accounting-erp-dev` (`aws-1-ap-southeast-1.pooler.supabase.com:5432`, user `erp_migrator`, `.certs/prod-ca-2021.crt`) with **zero remote writes**:

| Preflight Check                        | Verified Live Result on `pnipvspmywinnbnwzhkf`                                                                                                                   | Status                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Project Reference & Pooler Endpoint    | `pnipvspmywinnbnwzhkf` / `aws-1-ap-southeast-1.pooler.supabase.com:5432` (Supavisor Session Pooler; port `6543` rejected)                                        | **PASS**                                         |
| Transport Layer Security               | `ssl = true`, `TLSv1.3`, cipher `TLS_AES_256_GCM_SHA384`, `sslmode=verify-full` + Supabase Root CA                                                               | **PASS**                                         |
| Server Engine Version                  | `PostgreSQL 17.12 on aarch64-unknown-linux-gnu`                                                                                                                  | **PASS**                                         |
| Deployed Migrations (`01`–`05`)        | Exactly `5` rows in `public._prisma_migrations`, all `finished_at IS NOT NULL`, **100% SHA-256 checksum match** with local files                                 | **PASS**                                         |
| Logical Schemas & Ownership            | All `12` ERP schemas exist and are owned exclusively by `erp_migrator`                                                                                           | **PASS**                                         |
| Existing Application Tables            | Exactly `15` tables (`14` in `platform`, `1` in `audit`); `0` tables in `config` or `accounting`                                                                 | **PASS**                                         |
| Role Privilege Separation              | Both `erp_migrator` and `erp_app_runtime` strictly `rolsuper=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolbypassrls=false`, `rolinherit=false`        | **PASS**                                         |
| Extension Compatibility (`btree_gist`) | `default_version = "1.7"`, `installed_version = null` — **zero extensions required** by Migrations `06`, `07`, or `08`                                           | **PASS**                                         |
| Storage & Connection Headroom          | Database size `13 MB`; active connections `16 / 60` (`44` spare slots)                                                                                           | **PASS**                                         |
| Pre-Migration Backup Tooling           | Free plan lacks PITR/automated production backups; local Windows PATH lacks `pg_dump`; Docker `postgres:17-alpine` verified available for TLS `pg_dump` snapshot | **READY (Docker `pg_dump` Required Pre-Deploy)** |

### Verified Checksums of Deployed Migrations (`01`–`05` — Preserved Untouched)

| #   | Migration Directory                                      | SHA-256 Checksum (Local = Hosted Match)                            |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------ |
| 01  | `20261128073000_phase02_init_schemas_and_platform`       | `4249ed95b6ce9a7f46998ffaf7e64fe0e4da8103c6822f5166dae7b9d53925c4` |
| 02  | `20261128073100_phase02_rls_helpers_and_grants`          | `29b0f2167809596f5d4a29513bed5f82584c9bb4cc24603bea99deb45cb36a06` |
| 03  | `20261128090000_phase03_identity_org_rbac_audit`         | `3b616f6d165b00e0ca031c12356194c2bf7960a662891ff29ad1974d89823e31` |
| 04  | `20261128090100_phase03_identity_rls_helpers_and_grants` | `e6661b67282d0b3861b2136ec9a06a2007dc0cb20383f55a27a94848b9909f91` |
| 05  | `20261128110000_phase03a_iam_security_hardening`         | `3835444574e2d0c5f477cd5f697fcd621f6772b23708284018a93926a3c658a6` |

---

## 2. Revised Forward-Only Migration Set Pending Explicit Approval (`06` + `07` + `08`)

The pending migrations are the `migration.sql` files under the directories below in `packages/database/prisma/migrations/`. They are expected to move the hosted development database from 5 applied migrations and 15 tables to 8 applied migrations and 31 tables without new PostgreSQL extensions. Confirm final drift and effective privileges after deployment.

| #   | Migration Directory                                        | SHA-256 Checksum                                                   | Purpose                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 06  | `20261129040000_phase04_financial_config_calendar_coa`     | `85c593f0467d1d11b80ba72094ea458e328456725c4cbfca7b4ea6622e97aba7` | 16 new Phase 04 tables (`7` `config`, `8` `accounting`, `1` `audit`), enums, composite FKs, CHECK constraints, 14 ISO currencies, 89-account illustrative travel template (`is_accountant_approved = false`), 65 permissions sync       |
| 07  | `20261129040100_phase04_financial_rls_triggers_and_grants` | `ee591336d26e4c70c139b67c679fde3fe02ea2e7f556527270da25c5de3aa15a` | 10 baseline financial triggers, `ENABLE + FORCE RLS` across 13 company-scoped tables, fail-closed branch-write denial, least-privilege `erp_app_runtime` grants (zero `DELETE`), explicit `REVOKE` from `PUBLIC`/`anon`/`authenticated` |
| 08  | `20261129040200_phase04a_financial_integrity_hardening`    | `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4` | **Phase 04A Remediation (`DB-01`–`DB-06`) — see exact summary below**                                                                                                                                                                   |

### Exact Contents of New Forward-Only Migration 08 (`20261129040200_phase04a_financial_integrity_hardening`)

- **Zero Extensions & Zero Privilege Expansion:** Uses only built-in PostgreSQL 17 functions (`pg_advisory_xact_lock`, `hashtextextended(..., 0)`, `daterange`). Grants zero new privileges to `erp_app_runtime` or `erp_migrator`, and explicitly revokes `EXECUTE` on all updated/new functions from `PUBLIC`, `anon`, and `authenticated`.
- **Schema Columns Added (Prisma-synced):**
  1. `config.company_financial_profiles.policy_payload JSONB NOT NULL DEFAULT '{}'::jsonb` (`DB-04` — prevents silent loss of draft policy settings prior to submission).
  2. `accounting.account_template_applications.request_hash VARCHAR(64)` (`DB-04` / `APP-02` — binds idempotency key to canonical SHA-256 request digest so conflicting reuse returns `409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`).
- **Constraints & Triggers Hardened:**
  1. `ck_policy_approved_metadata` & `ck_exchange_rates_approved_metadata`: blocks `status IN ('approved', 'superseded')` whenever `approved_by_user_id IS NULL` or `approved_at IS NULL` (`DB-02a`).
  2. `config.protect_approved_policy_version`: upgrades to `BEFORE INSERT OR UPDATE`, enforces single active `approved` policy per company, blocks overlapping effective date ranges (`daterange(..., '[]') && ...`) across `approved`/`superseded` versions, and upgrades lock to 64-bit `hashtextextended` (`DB-02b`, `DB-06`).
  3. `platform.protect_company_financial_anchors` (`BEFORE UPDATE ON platform.companies`): blocks mutating `base_currency` once company currency or policy rows exist, and blocks mutating `timezone` once an approved or posting-locked financial profile exists (`DB-02c`).
  4. `accounting.validate_financial_year_no_overlap` & `accounting.validate_accounting_period`: unifies BOTH onto the single 64-bit `accounting_calendar:{tenant}:{company}` lock + `FOR KEY SHARE` on parent FY, eliminating concurrent FY-shrink vs period-insert write-skew across separate connections (`DB-05`, `DB-06`).
  5. `accounting.validate_account_hierarchy`, `accounting.validate_control_account_mapping`, `accounting.validate_posting_account_mapping`: unifies ALL THREE onto the single 64-bit `accounting_coa:{tenant}:{company}` lock + `FOR KEY SHARE` on target account, eliminating concurrent account-deactivation vs control/posting-mapping write-skew (`DB-01`, `DB-06`).
  6. `accounting.sync_descendant_account_depths` (`AFTER UPDATE ON accounting.accounts WHEN (NEW.hierarchy_depth IS DISTINCT FROM OLD.hierarchy_depth)`): automatically cascades `hierarchy_depth` updates to all descendants on subtree reparenting (`DB-03`).
  7. `trg_financial_config_events_no_truncate` & `trg_security_events_no_truncate`: statement-level `BEFORE TRUNCATE` triggers on both append-only `audit` tables as defense-in-depth even for table owner `erp_migrator` (`DB-04`).

---

## 3. Deployment Gates and Preflight

1. Obtain explicit approval for the exact ordered set and its SHA-256 checksums. Complete the local handover gates in the [Codex handover report](../architecture/codex-handover-report.md), including restricted-role replay on PostgreSQL 17 and resolution of release-blocking findings. If the approved set changes, review the revised checksums and obtain renewed approval before deployment.
2. In a controlled maintenance window, pause writers and competing migration jobs. Confirm the development project reference, Session Pooler on port `5432`, PostgreSQL version and available disk/connections. Verify the CA and hostname using `sslmode=verify-full` and confirm the live connection is TLS. Keep the runtime, migration and backup credentials separate. The local runtime settings are in `.env.hosted-dev`. The ignored `.env.hosted-dev.admin` file currently supplies the migration-role URL.
3. Run `pnpm prisma:migrate:status` in a process scoped to the hosted development migrator credentials. Confirm exactly five finished migrations whose names and checksums match Section 1, exactly Migrations 06–08 pending, and zero failed or unresolved rows. Check the existing ERP schemas, table ownership, role attributes, runtime grants and public Data API exposure against the [provisioning runbook](./supabase-provisioning-runbook.md). Halt on any mismatch.
4. Verify that the restricted `erp_migrator` owns the ERP schemas and the affected tables/functions, has the required access to the Prisma history, and can operate on the intended database without superuser, `BYPASSRLS` or new blanket privileges. Confirm `erp_app_runtime` is separately authenticated and restricted to its table and function grants. Review data preconditions, including permission-seed consistency and approval metadata if any Phase 04 objects or rows are unexpectedly present.

## 4. Secure Pre-Migration Backup

- Keep the maintenance window in effect. Use PostgreSQL 17 `pg_dump` and a dedicated authorised backup session with sufficient privileges to capture **all** rows of forced-RLS tables and to read `public._prisma_migrations`. Verify those privileges first. Use the existing bootstrap admin only if authorised and sufficient for this backup. Keep `erp_migrator` restricted. An RLS-filtered archive is insufficient for recovery.
- Use TLS hostname and CA verification. Pass connection settings to libpq via a protected `PGPASSFILE` or an equivalent approved secret source. Avoid URLs or passwords in command arguments, shell history, Docker metadata, or logs. Write custom-format archives to a private, access-controlled, encrypted location **outside the repository**.
- Produce two archives from the same quiesced database. The first uses twelve `--schema` selectors for `platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, and `config`. The second uses only `--table=public._prisma_migrations`. PostgreSQL ignores schema selection when a table selector is present. Record cluster role and ownership prerequisites separately, without passwords. [PostgreSQL 17 pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)
- Verify both commands exit successfully, both files are nonempty, and `pg_restore --list` shows expected schema, table, data and migration-history entries. Record SHA-256 digests. Restore both into isolated local PostgreSQL 17 with prerequisite roles provisioned, using `pg_restore --exit-on-error`. Verify migration continuity, representative row counts, RLS/ownership and runtime isolation before treating the artifacts as recoverable. Follow the [backup and recovery runbook](./backup-and-recovery.md) for restore controls.

## 5. Restricted Deployment and Verification

1. Execute the approved sequence via `pnpm prisma:migrate:deploy`, once, as `erp_migrator` over strict TLS using `DIRECT_DATABASE_URL` on port `5432`. Keep application startup independent from migration execution. Preserve the command exit code and sanitised output.
2. Run `pnpm prisma:migrate:status` and `pnpm --filter @erp/database exec prisma migrate diff --config ./prisma.config.ts --from-config-datasource --to-schema ./prisma --exit-code`. Require eight finished rows, expected SHA-256 checksums and no Prisma schema drift. Inspect catalog evidence separately for RLS, triggers, constraints, ACLs and function security, which are not fully represented by Prisma.
3. Verify 31 ERP tables across 12 schemas, with 27 forced-RLS tables and four intentional read-only catalogs. Verify no new extension, the Migration 08 columns and checks, hierarchy and calendar trigger installation, audit protections, and the expected effective runtime ACLs. Runtime has zero financial/organisation/audit `DELETE`, no direct external-identity or migration-history access, and no DDL or `BYPASSRLS`. Confirm no unintended ERP privileges or Data API exposure for `PUBLIC`, `anon` or `authenticated`. Verify 65 permissions, 14 currencies, and the 89 unapproved template rows (18 groups, 71 posting, 20 control purposes, three contra).
4. Run the existing separately gated Phase 03A hosted smoke (`pnpm test:hosted-smoke` with explicit hosted approval and the intended development variables). Then run controlled Phase 04 synthetic checks for readiness, JWKS and MFA, currency/template reads, fail-closed cross-company/branch isolation, and an auditable configuration action. Review the Phase 04 smoke cases before execution because the existing hosted suite covers Phase 03A only. Use synthetic data and record what was written under the approved test plan. Resume development writes only after evidence and review.

## 6. Failure Recovery

- Stop immediately and keep writers paused if an apply fails or the outcome is uncertain. Reconcile Prisma's migration history, PostgreSQL system catalogs and logs with the exact failed migration. These three files contain no explicit transaction wrapper. Confirm actual rollback or partial state before deciding on recovery. [Prisma Migrate transaction guidance](https://www.prisma.io/blog/prisma-migrate-dx-primitives)
- Prefer an authorised forward fix for a committed defect. Only consider resolving a failed migration as rolled back after proving its effects are absent or reverted, then verify the separately reviewed recovery plan. For data loss, use the backup to restore and validate state in an isolated environment before making a separately approved recovery change to the hosted project.
- Preserve all applied migration files and diagnostic evidence. The ERP snapshot covers application SQL and migration history. Any Supabase Auth or Storage recovery has its own scope and authorisation.

## 7. Cost and Authorisation

Expected incremental provider cost is **USD 0** assuming the existing development project remains within Free plan quotas, with existing local PostgreSQL tooling and backup storage. The Free plan lists 500 MB per project and excludes automatic backups and PITR. Verify the actual project plan and headroom during the authorised preflight. [Supabase pricing](https://supabase.com/pricing)

Separate user authorisations govern the local Git checkpoint, hosted preflight/backup/deploy/smoke for the exact set, and Phase 05. Qualified professional and internal approvals remain required for actual company financial configuration and posting.
