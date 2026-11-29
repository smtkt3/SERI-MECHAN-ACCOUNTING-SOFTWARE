# Phase 04 Hosted Supabase Migration Deployment Plan (`travel-accounting-erp-dev`)

> **Deployment Status:** **PREPARED ONLY — NOT EXECUTED.**
> **Explicit Approval Required:** Per Phase 04 governance rules, Migrations `06` and `07` have been strictly developed and verified locally against Docker PostgreSQL 17. They will **NOT** be deployed to hosted Supabase until separate explicit user approval is granted.
> **Target Development Project ONLY:** `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, Region: `ap-southeast-1`, PostgreSQL `17.12`, Plan: Free).
> **Strict Project Isolation:** `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`) and any other unrelated projects will NEVER be accessed or modified.

---

## 1. Hosted PostgreSQL 17.12 Compatibility Verification (Read-Only Pre-Check)

Read-only metadata inspection of `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, `PostgreSQL 17.12`) performed before Phase 04 schema design confirmed:

- `btree_gist` extension has `default_version = "1.7"` and **`installed_version = null`**.
- `erp_migrator` is strictly `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS` and owns all 12 application schemas (`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`).
- **Zero-Extension Design Verified:** Migrations `06` and `07` require **zero PostgreSQL extensions** (`CREATE EXTENSION` is never executed). Non-overlapping financial years, non-overlapping ordinary accounting periods, and cycle-free COA reparenting are enforced via transaction-scoped `pg_advisory_xact_lock(...)` inside `SECURITY INVOKER` `BEFORE INSERT OR UPDATE` triggers using built-in PostgreSQL `daterange` operators.
- **Zero Privilege Expansion Required:** `erp_migrator` needs **zero** new roles, superuser powers, or changes to `auth`/`storage`/`realtime`/`public`.

---

## 2. Exact Forward-Only Migrations Pending Deployment

Currently deployed on `pnipvspmywinnbnwzhkf`: Migrations `01` through `05` (`5` applied migrations, `15` tables).
Pending Phase 04 forward-only migrations (`2` new migrations -> `7` total applied, `31` total application tables):

### Migration 06: `packages/database/prisma/migrations/20261129040000_phase04_financial_config_calendar_coa/migration.sql`

- **16 New Application Tables Across 3 Existing Logical Schemas:**
  - `config` (`7` tables): `currencies`, `company_financial_profiles`, `accounting_policy_versions`, `company_currencies`, `exchange_rates`, `document_numbering_policies`, `financial_dimensions`.
  - `accounting` (`8` tables): `financial_years`, `accounting_periods`, `accounts`, `account_templates`, `account_template_items`, `account_template_applications`, `control_account_mappings`, `posting_account_mappings`.
  - `audit` (`1` table): `financial_configuration_events` (append-only).
- **Enums & Constraints:** All Phase 04 enums, UUIDv7 PK columns, composite ownership foreign keys (`(tenant_id, company_id) -> platform.companies(tenant_id, id) ON DELETE RESTRICT`), self-referencing composite COA FK (`(tenant_id, company_id, parent_account_id)`), and DB-level `CHECK` constraints (`rate > 0`, `source <> target`, `start_date <= end_date`, `approved_by <> created_by`, `version >= 1`).
- **Deterministic Catalog Seeds (Zero Real Company Financial Data):**
  - `14` ISO 4217 currencies (`MYR`, `BDT`, `USD`, `SGD`, `EUR`, `GBP`, `JPY`, `AED`, `SAR`, `THB`, `IDR`, `CNY`, `KWD`, `AUD`).
  - `1` illustrative versioned Malaysian travel agency COA template (`MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0`, `89` accounts, explicitly `is_accountant_approved = false`).
  - Sync of `platform.permissions` (`44 -> 65` total; `3` promoted, `21` added) and `platform.role_permissions` for the 15 protected system roles using a temporary migrator-only policy (`rls_migrator_role_permissions_system_seed`, dropped immediately inside Migration 06 once seed completes — zero runtime exposure!).

### Migration 07: `packages/database/prisma/migrations/20261129040100_phase04_financial_rls_triggers_and_grants/migration.sql`

- **10 Concurrency-Safe & Immutability Triggers:**
  1. `config.validate_company_currency` (base currency must match `platform.companies.base_currency`, single active base currency, cannot disable base currency).
  2. `config.protect_approved_policy_version` (immutable once `approved`/`superseded`; controlled supersession only).
  3. `config.validate_and_protect_exchange_rate` (immutable once `approved`, duplicate active/draft pair guard).
  4. `config.validate_document_numbering_policy` (advisory-locked active uniqueness per company/doc type/branch/effective date).
  5. `accounting.validate_financial_year_no_overlap` (advisory-locked non-overlapping `daterange` per company + protects shrinking outside existing periods).
  6. `accounting.validate_accounting_period` (advisory-locked strict containment inside parent FY + non-overlapping ordinary periods).
  7. `accounting.validate_account_hierarchy_and_lifecycle` (advisory-locked group-only parent, classification match, cycle & depth `<= 8` prevention, active control/posting mapping deactivation guard, posted-activity immutability guard).
  8. `accounting.validate_control_account_mapping` (active posting account + semantic classification invariant).
  9. `accounting.validate_posting_account_mapping` (active posting account validation).
  10. `audit.prevent_financial_config_event_mutation` (blocks `UPDATE`/`DELETE` on `audit.financial_configuration_events`).
- **RLS & Least-Privilege Grants (`erp_app_runtime`):**
  - `ENABLE + FORCE ROW LEVEL SECURITY` on all 13 company-scoped Phase 04 tables; write policies explicitly require `platform.current_scope_level() IN ('tenant', 'company')` (fail-closed against branch-to-company escalation).
  - `SELECT`-only on `config.currencies`, `accounting.account_templates`, `accounting.account_template_items`.
  - `SELECT, INSERT` only on `audit.financial_configuration_events` and `accounting.account_template_applications`.
  - `SELECT, INSERT, UPDATE` (ZERO `DELETE`) on remaining 11 Phase 04 tables.
  - Explicit `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated` across all new tables and trigger functions; zero PostgREST API exposure.

---

## 3. Authorised Deployment Procedure (Execute ONLY After Explicit Approval)

1. **Pre-Flight Backup & Target Identity Verification:**
   - Confirm `.env.hosted-dev` points strictly to `pnipvspmywinnbnwzhkf` (`aws-1-ap-southeast-1.pooler.supabase.com:5432`, `sslmode=verify-full`, `DATABASE_SSL_ROOT_CERT_PATH=.certs/prod-ca-2021.crt`).
   - Run logical backup snapshot (`pg_dump --schema=platform --schema=audit ...` or Supabase dashboard backup check) before executing migrations.
   - Verify `pnpm --filter @erp/database exec prisma migrate status --config ./prisma.config.ts` reports `5` applied and `2` pending (`20261129040000_*`, `20261129040100_*`).
2. **Deploy Migrations Strictly as `erp_migrator`:**
   ```powershell
   pnpm --filter @erp/database exec prisma migrate deploy --config ./prisma.config.ts
   ```
3. **Zero-Drift & Post-Deploy Read-Only Audits:**
   - Verify `prisma migrate diff --from-config-datasource --to-schema ./prisma --exit-code` returns `0`.
   - Verify `pg_class` reports `31` total tables across `platform` (`14`), `audit` (`2`), `config` (`7`), and `accounting` (`8`), with `27` `ENABLE + FORCE RLS` tables and `4` intentional global read-only catalog tables (`platform.permissions`, `config.currencies`, `accounting.account_templates`, `accounting.account_template_items`).
   - Verify `information_schema.table_privileges` for `erp_app_runtime` shows ZERO `DELETE` grants on all Phase 04 tables and ZERO grants for `anon`/`authenticated`.
   - Verify `SELECT COUNT(*) FROM platform.permissions` = `65`, `SELECT COUNT(*) FROM config.currencies` = `14`, `SELECT COUNT(*) FROM accounting.account_template_items` = `89`.
4. **Hosted Dev Smoke Verification (Synthetic Dev Data Only):**
   - Run existing `pnpm test:hosted-smoke` (`2/2`) plus a synthetic Phase 04 hosted smoke verification (readiness check, currency catalog read, illustrative template preview, and fail-closed RLS probe against `DEV-MY-01`) without leaving real company accounting policies behind.

---

## 4. Recovery & Rollback Posture

- Prisma migrations in this repository are strictly **forward-only** (never execute `prisma migrate reset` on hosted Supabase).
- Both Migration 06 and Migration 07 execute transactionally in PostgreSQL; if any statement fails, PostgreSQL rolls back the failing migration atomically.
- If a post-deploy defect is discovered after successful migration, recover via a controlled forward-fix migration (`Migration 08`) or restore from the pre-migration logical snapshot — never via destructive schema resets.
