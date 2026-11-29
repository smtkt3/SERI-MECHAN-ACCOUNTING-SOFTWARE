# PostgreSQL & Supabase Database Architecture Standards

> **Primary Database:** Single physical PostgreSQL database hosted on Supabase (superseding Neon and initial AWS RDS proposals).
> **ORM & Query Strategy:** Prisma `7.10.1` (`@prisma/adapter-pg`, GA `multiSchema`) for master data, standard transactional entities, and migration history; parameterised native PostgreSQL SQL (`pg` / `tx.$queryRaw`) for GL, trial balance, ageing, reconciliation, consolidation, and bulk operations.

---

## 1. Approved 12 Logical PostgreSQL Schemas & Least-Privilege Ownership

All application data lives inside **one physical PostgreSQL database** partitioned logically into **12 approved schemas** declared in `packages/database/prisma/schema.prisma` (`schemas = [...]`). They are **NOT** separate physical databases.

| #   | Logical Schema | Owning Modules (Ref: `module-boundaries.md`)                                                                                                                                       | Runtime Role (`erp_app_runtime`) Privilege Profile                                                                                                                                                 |
| --- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `platform`     | 01 IAM, 02 Tenants, 03 Companies, 04 Branches, 05 Departments, 30 Approvals, 31 System Admin                                                                                       | `SELECT, INSERT, UPDATE` (no blanket `DELETE`; approval decisions append-only)                                                                                                                     |
| 2   | `accounting`   | 07 General Accounting (COA, Posting Rules, `journal_headers`, `journal_lines`, `gl_period_balances`, Accruals, Prepayments, FX Revaluations)                                       | **Protected Ledger:** `SELECT, INSERT` on posted journals (NO `DELETE`; immutability triggers block `UPDATE` on posted rows); controlled `UPDATE` on draft journals/metadata only                  |
| 3   | `travel`       | 08 Customers (B2B Agents, Wallets, Credit Limits, Deposits), 09 Travel Operations (Orders, Tickets, Coupons, Exchanges, Refunds, Chargebacks, Hotels/Visas/Tours)                  | `SELECT, INSERT, UPDATE` (wallet/credit ledgers append-only; no hard delete of ticket/order records)                                                                                               |
| 4   | `airlines`     | 10 IATA & Airline Finance (Airlines, BSP Cycles, BSPlink Imports, Remittances, Bank Guarantees, Direct Deposits, ADM/ACM Memos, Commissions/Overrides)                             | `SELECT, INSERT, UPDATE` (raw BSPlink import records immutable once stored; no hard delete)                                                                                                        |
| 5   | `finance`      | 11 AR, 12 AP, 13 Banking & Cash, 14 Reconciliation, 23 Budgets                                                                                                                     | `SELECT, INSERT, UPDATE` (reconciliation snapshots & settled vouchers immutable; no hard delete)                                                                                                   |
| 6   | `business`     | 15 Procurement, 16 Expenses, 17 Payroll & HR, 18 Inventory & Travel Allotments, 20 Property & Rental                                                                               | `SELECT, INSERT, UPDATE` (approved payroll runs immutable; strict RBAC/RLS on payroll tables)                                                                                                      |
| 7   | `assets`       | 19 Fixed Assets & Tax Capital Allowances, 21 Investments, Fixed Deposits, Loans & Director Accounts                                                                                | `SELECT, INSERT, UPDATE` (no hard delete of historical depreciation/disposal/loan schedules)                                                                                                       |
| 8   | `compliance`   | 22 Tax & Compliance (Tax Codes/Rates, LHDN MyInvois Docs/Submissions, SST Returns, Corporate Tax, CP204, WHT, Compliance Calendar)                                                 | `SELECT, INSERT, UPDATE` (validated MyInvois submissions & filed returns immutable; no hard delete)                                                                                                |
| 9   | `audit`        | 26 Audit & Financial Closing (`financial_audit_events`, `security_audit_logs`, Close Checklists, Auditor Workspace, PBC, Legal Holds), 27 Document Evidence Metadata & Access Logs | **Append-Only Protected:** `SELECT, INSERT` ONLY on `financial_audit_events`, `security_audit_logs`, and `document_access_logs` (**NO `UPDATE`, NO `DELETE`**); legal-hold triggers block deletion |
| 10  | `integration`  | 28 External Integrations (`outbox_events`, `integration_inbox_events`, Connections, Sync Runs, Dead-Letter Queue), 29 Notifications                                                | `SELECT, INSERT, UPDATE` (controlled status transitions & DLQ replay; retention pruning via dedicated scheduled maintenance procedure)                                                             |
| 11  | `reporting`    | 24 Financial Reporting (Definitions, Versioned Snapshots, Consolidation Layer, Saved Views), 25 Financial Intelligence (KPI Snapshots, Cash Forecasts, Risk Alerts, AI Query Logs) | `SELECT, INSERT, UPDATE` (published close snapshots immutable; AI logs append-only)                                                                                                                |
| 12  | `config`       | 06 Financial Configuration (Financial Years, Accounting Periods, Currencies, Historical Exchange Rates, Document Sequences, Tolerance Policies, Feature Flags)                     | `SELECT, INSERT, UPDATE` (historical FX rates & closed period records protected against destructive edits)                                                                                         |

### Supabase Data API & Managed Schema Guardrails

- **Supabase-Managed Schemas Untouched:** NEVER modify Supabase-managed `auth`, `storage`, `realtime`, or `extensions` schemas.
- **Zero PostgREST Exposure:** Remove all 12 ERP schemas from Supabase PostgREST exposed schemas and grant **zero** privileges (`USAGE`, `SELECT`, `INSERT`, `UPDATE`, `DELETE`) to `anon` or `authenticated` roles across all 12 schemas. All client access flows exclusively through NestJS.
- **Single Migration Ownership & 3-Role Local Bootstrap (Updated Phase 02):** `erp_migrator` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) via Prisma Migrate owns creating the 12 schemas, tables, constraints, triggers, RLS helpers/policies, and per-table least-privilege grants. Local Docker bootstrap (`infrastructure/docker/postgres/init-roles.sql`, run by `postgres` admin) provisions both non-superuser `erp_migrator` and restricted `erp_app_runtime` (`NOBYPASSRLS`) and revokes unsafe `PUBLIC` grants—never competing with Prisma Migrate. See the complete Phase 02 specification suite in `docs/database/` (`enterprise-database-architecture.md`, `tenant-isolation-and-rls.md`, `database-roles-and-privileges.md`, `migration-runbook.md`, `supabase-provisioning-runbook.md`, and `entity-relationship-diagrams.md`).

---

## 2. Naming, Keys, Timestamps & Timezones

| Element                   | Standard                                                                                                                                                               | Example                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Table Names               | `snake_case`, plural nouns within their logical schema                                                                                                                 | `accounting.journal_headers`, `audit.financial_audit_events`      |
| Column Names              | `snake_case`, descriptive                                                                                                                                              | `tenant_id`, `company_id`, `accounting_date`, `base_debit_amount` |
| Primary Keys              | `id UUID PRIMARY KEY` (UUIDv7 preferred for high-volume ledgers/events for B-tree locality)                                                                            | `id UUID NOT NULL`                                                |
| Foreign Keys              | Named `fk_<table>_<ref_table>`, composite tenant-aware FKs `(tenant_id, company_id, ref_id)` on financial tables                                                       | `FOREIGN KEY (tenant_id, company_id, journal_header_id)`          |
| Unique / Check / Indexes  | `uq_<table>_<cols>`, `ck_<table>_<rule>`, `idx_<table>_<cols>` leading with `(tenant_id, company_id, ...)`                                                             | `UNIQUE (company_id, idempotency_key)`                            |
| System Timestamps         | `TIMESTAMPTZ` in **UTC** (`created_at`, `updated_at`, `posted_at`, `approved_at`, `occurred_at`)                                                                       | `2026-11-28T05:00:00.000Z`                                        |
| Business/Accounting Dates | `DATE` (calendar date in legal company timezone, initially `Asia/Kuala_Lumpur`); distinguish `document_date`, `transaction_date`, `accounting_date`, `settlement_date` | `2026-11-28`                                                      |

---

## 3. Multi-Tenant Isolation, RLS & Unified Transaction Boundary

1. **Transaction-Scoped Context (Supavisor-Safe):** Never use session-level `SET` on pooled connections. Always bind `SELECT set_config('app.current_tenant_id', $1, true)` and `SELECT set_config('app.current_company_id', $2, true)` (`SET LOCAL`) inside the active transaction.
2. **Unified Prisma + Native SQL Rule (`MED-09`):**
   - Pure native SQL transactions use `withTenantTransaction(pool, scope, fn)` in `@erp/database`.
   - Combined Prisma ORM + native SQL financial use cases MUST use `executeUnifiedPrismaTenantTransaction(prisma, scope, fn)` in `@erp/database`, executing `tx.$executeRaw` / `tx.$queryRaw` and Prisma queries inside the **same interactive Prisma `$transaction` and PostgreSQL connection**.
   - **Prohibited:** Borrowing a separate `pg.PoolClient` outside an active Prisma `$transaction` while claiming both operations are atomic or share `SET LOCAL` RLS scope.
3. **Failure, Rollback & Uncertain Commit Safety (`HIGH-03`):**
   - Attach mandatory `pool.on('error', ...)` handlers so Supavisor idle disconnects never crash Node.js.
   - If `BEGIN`, `ROLLBACK`, or `COMMIT` fails, destroy the broken connection (`client.release(true)`) instead of returning an aborted socket to `pg.Pool`, while preserving the original business exception.
   - A failed `COMMIT` throws `UncertainTransactionCommitError` (`commitUncertain: true`): callers MUST **NEVER** blindly auto-retry uncertain financial commits—reconcile first via unique `idempotency_key` / authoritative database state.
4. **RLS Enforcement (Phase 02):** `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on all tenant-owned tables; `erp_app_runtime` is strictly `NOSUPERUSER NOBYPASSRLS` and does not own tables.

---

## 4. Supabase Connection Pooling, TLS & Timeout Policies

| Connection Type                                                        | Target & Port                                                                                                                    | IPv4 / IPv6                         | Prepared Statements                 | Usage                                                                                   |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------- |
| **Supavisor Transaction Pooler**                                       | `*.pooler.supabase.com:6543` (`?pgbouncer=true` unless Supavisor `named_prepared_statements` feature flag is explicitly enabled) | IPv4 & IPv6                         | Disabled unless native flag enabled | Deferred for verified runtime scale-out                                                 |
| **Supavisor Session Pooler** (`DATABASE_URL` or `DIRECT_DATABASE_URL`) | `*.pooler.supabase.com:5432`                                                                                                     | IPv4 & IPv6                         | Supported                           | Hosted runtime and restricted Prisma Migrate via separate roles                         |
| **Direct Connection** (`DATABASE_URL` or `DIRECT_DATABASE_URL`)        | `db.<project-ref>.supabase.co:5432`                                                                                              | IPv6 default (IPv4 add-on optional) | Full                                | Runtime, restricted Prisma Migrate and authorised logical backup through separate roles |

### Mandatory TLS & Workload Timeout Budgets (`MED-02`)

- **Strict Non-Local TLS:** Certificate verification (`rejectUnauthorized: true`, rejecting `sslmode=disable|no-verify`) is enforced for **ALL non-local databases** regardless of `NODE_ENV`. Local disposable hosts (`localhost`, `127.0.0.1`, `::1`, `postgres`, `postgres-test`) are explicitly allowlisted for TLS-free Docker dev/testing.
- **Timeout Profiles (`DATABASE_TIMEOUT_POLICIES` in `@erp/database`):**
  - **API Interactive:** connect `5s`, statement `15s`, query `20s`, idle `30s`.
  - **Readiness Probe:** connect/statement/query `3s` (sanitized errors in staging/production).
  - **Worker Batch Jobs:** connect `10s`, statement `120s`, query `130s`.
  - **Async Financial Reports:** connect `10s`, statement `300s`, query `310s`.

---

## 5. Evidence-Driven Future Scaling & Recovery Strategy

- **Backups & Recovery:** Supabase PITR + independent encrypted backups (proposed production target `RPO <= 15m`, `RTO <= 4h`, verified via restore rehearsals before go-live).
- **Scaling Path:** No premature partitioning, sharding, or read replicas in Phases 01–06. Introduce read replicas (reporting snapshots only—never final balances) or declarative partitioning on `accounting.journal_lines` and `audit.financial_audit_events` only when measured workloads (1M–10M+ records) justify them.
