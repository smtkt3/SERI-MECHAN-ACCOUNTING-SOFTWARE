# PostgreSQL & Prisma Database Naming Conventions

> **Authoritative Standard:** All physical PostgreSQL objects use lowercase `snake_case`. TypeScript and Prisma model names use idiomatic `PascalCase` / `camelCase` mapped explicitly via `@@map`, `@map`, and `@@schema`.

---

## 1. Object Naming Rules

| Database Object                | Physical PostgreSQL Convention                                                                                                            | Example                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Schema**                     | Lowercase singular domain noun (`snake_case`)                                                                                             | `platform`, `accounting`, `airlines`, `compliance`                                             |
| **Table**                      | Lowercase plural noun (`snake_case`) within schema                                                                                        | `platform.tenants`, `platform.companies`, `platform.branches`, `accounting.journal_headers`    |
| **Column**                     | Lowercase descriptive `snake_case`; booleans prefixed `is_` / `has_` / `can_`; timestamps suffixed `_at`; business dates suffixed `_date` | `tenant_id`, `legal_name`, `base_currency`, `is_active`, `created_at`, `accounting_date`       |
| **Enum Type**                  | Lowercase `snake_case` inside owning schema                                                                                               | `platform.tenant_status`, `platform.company_status`, `platform.branch_status`                  |
| **Primary Key**                | `pk_<schema>_<table>` (or Prisma default `<table>_pkey` if unambiguous; explicit `map` preferred for custom SQL)                          | `tenants_pkey`, `companies_pkey`, `branches_pkey`                                              |
| **Foreign Key**                | `fk_<table>_<referenced_table>[_<qualifier>]`                                                                                             | `fk_companies_tenant`, `fk_branches_tenant_company`                                            |
| **Unique Constraint / Index**  | `uq_<table>_<columns>`                                                                                                                    | `uq_tenants_code`, `uq_companies_tenant_id_id`, `uq_branches_tenant_company_code`              |
| **Check Constraint**           | `ck_<table>_<rule>`                                                                                                                       | `ck_tenants_code_format`, `ck_companies_base_currency_iso4217`, `ck_branches_version_positive` |
| **Non-Unique Index**           | `idx_<table>_<leading_cols>`                                                                                                              | `idx_companies_tenant_status`, `idx_branches_tenant_company_status`                            |
| **Partial Index**              | `idx_<table>_<cols>_<predicate>`                                                                                                          | `idx_outbox_pending_available_at` (future Phase 05)                                            |
| **Helper Function**            | `<schema>.<verb_noun>()`                                                                                                                  | `platform.current_tenant_id()`, `platform.matches_optional_company_scope(uuid)`                |
| **RLS Policy**                 | `rls_<table>_<scope_purpose>`                                                                                                             | `rls_tenants_tenant_isolation`, `rls_companies_tenant_company_isolation`                       |
| **Trigger Function / Trigger** | `fn_trg_<table>_<action>()` / `trg_<table>_<timing>_<action>`                                                                             | `trg_journal_headers_block_posted_update` (future Phase 05)                                    |
| **View / Materialized View**   | `vw_<domain>_<purpose>` / `mv_<domain>_<purpose>`                                                                                         | `reporting.vw_trial_balance_current` (future Phase 06)                                         |
| **Prisma Migration Folder**    | `YYYYMMDDHHMMSS_phase<NN>_<concise_snake_summary>`                                                                                        | `20261128073000_phase02_init_schemas_and_platform`                                             |

---

## 2. Standard Lifecycle & Ownership Column Definitions

Include standard columns **only where justified by the entity lifecycle** (never copy blindly onto immutable append-only tables or reference lookups):

| Column       | PostgreSQL Type                                              | Usage Guidance                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`         | `UUID NOT NULL`                                              | Internal primary key (`@default(uuid(7))` in Prisma). Never a human-readable document number.                                                                                      |
| `tenant_id`  | `UUID NOT NULL`                                              | Required on every tenant-owned, company-owned, and branch-owned table.                                                                                                             |
| `company_id` | `UUID NOT NULL`                                              | Required on every legal-entity table (accounting, AR/AP, travel, payroll, tax); paired with `tenant_id` in composite FK to `platform.companies(tenant_id, id)`.                    |
| `branch_id`  | `UUID` (`NOT NULL` or nullable per entity)                   | Required on physical/branch-scoped tables (cashier shifts, branch stock); paired with `(tenant_id, company_id)` in composite FK to `platform.branches(tenant_id, company_id, id)`. |
| `status`     | Schema-scoped PostgreSQL `ENUM` (or `VARCHAR(32)` + `CHECK`) | Explicit entity lifecycle state (e.g., `active`, `suspended`, `inactive`).                                                                                                         |
| `created_at` | `TIMESTAMPTZ(6) NOT NULL DEFAULT now()`                      | System UTC insertion timestamp.                                                                                                                                                    |
| `updated_at` | `TIMESTAMPTZ(6) NOT NULL`                                    | System UTC last-modification timestamp (omitted on strictly append-only audit/ledger-line tables).                                                                                 |
| `created_by` | `UUID NULL`                                                  | Authenticated `actor_id` (introduced on user-authored operational/financial tables in Phase 03+ once IAM `users` exists).                                                          |
| `updated_by` | `UUID NULL`                                                  | Last modifying `actor_id` (mutable master/draft tables in Phase 03+; omitted on append-only tables).                                                                               |
| `version`    | `INTEGER NOT NULL DEFAULT 1`                                 | Optimistic concurrency token (`CHECK (version >= 1)`) on mutable master/aggregate roots; omitted on immutable append-only rows.                                                    |

---

## 3. Prohibited Naming Patterns

- No ambiguous single-word columns like `type`, `data`, `value`, `date`, or `amount` without domain qualification (use `transaction_date`, `accounting_date`, `base_debit_amount`, `event_type`).
- No `camelCase` or mixed-case quoted identifiers in PostgreSQL DDL (avoids quoting bugs in native SQL and BI/audit queries).
- No database-vendor-specific keywords (`user`, `order`, `group`, `check`) as unprefixed table or column names (`platform.users`, `travel.travel_orders`, `accounting.account_groups`).
