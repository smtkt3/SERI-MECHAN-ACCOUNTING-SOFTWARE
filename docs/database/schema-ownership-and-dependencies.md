# Logical Schema Ownership & Cross-Schema Dependency Matrix

> **Rule:** All 12 approved logical schemas live inside **one physical PostgreSQL database** and are created exclusively by Prisma Migrate running as `erp_migrator`. No business entity may be duplicated across schemas without an explicit Architecture Decision Record.

---

## 1. Twelve Logical Schemas — Ownership & Phase Activation

| #   | Schema        | Owning Modules (Ref: `module-boundaries.md`)                                               | Phase 02 Tables Implemented                       | Future Activation Phase(s) |
| --- | ------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------- | -------------------------- |
| 1   | `platform`    | 01 IAM, 02 Tenants, 03 Companies, 04 Branches, 05 Depts, 27 Documents, 29 Notif, 30 Approv | **`tenants`, `companies`, `branches`** (3 tables) | Phase 03 (IAM/Docs/Approv) |
| 2   | `config`      | 06 Financial Config (Years, Periods, Currencies, FX, Sequences, Rules), 31 System Admin    | _Reserved (0 tables)_                             | Phase 04                   |
| 3   | `accounting`  | 07 General Accounting (COA, Central Accounting Engine, Journals, GL, Accruals, FX Reval)   | _Reserved (0 tables)_                             | Phases 04–06               |
| 4   | `travel`      | 08 Customers (B2B Agents, Wallets, Credit, Deposits), 09 Travel Ops (Orders, Tickets, Ref) | _Reserved (0 tables)_                             | Phase 08                   |
| 5   | `airlines`    | 10 IATA BSP & Direct Airlines (BSP Cycles/Imports, Remittances, Guarantees, ADM/ACM, Comm) | _Reserved (0 tables)_                             | Phase 09                   |
| 6   | `finance`     | 11 AR, 12 AP, 13 Banking & Cash, 14 Reconciliation                                         | _Reserved (0 tables)_                             | Phase 10 (BSP recon Ph 09) |
| 7   | `business`    | 15 Procurement, 16 Expenses, 17 Payroll & HR, 18 Inventory & Travel Allotments             | _Reserved (0 tables)_                             | Phase 11                   |
| 8   | `assets`      | 19 Fixed Assets & Tax CA, 20 Property & Rental (Leases), 21 Investments & Financing        | _Reserved (0 tables)_                             | Phase 11                   |
| 9   | `compliance`  | 22 Tax & Compliance (Tax Codes/Rates, LHDN MyInvois, SST-02, Corporate Tax, CP204, WHT)    | _Reserved (0 tables)_                             | Phase 12                   |
| 10  | `audit`       | 26 Audit & Financial Closing (Financial/Security Audit Trails, Close, PBC, Legal Holds)    | _Reserved (0 tables)_                             | Phase 03 (core) & Phase 12 |
| 11  | `integration` | 28 External Integrations (Outbox, Inbox, Provider Connections, Sync Runs, DLQ)             | _Reserved (0 tables)_                             | Phase 05 (outbox) & Ph 08+ |
| 12  | `reporting`   | 23 Budgets, 24 Financial Reporting (Snapshots, Consolidation), 25 Financial Intelligence   | _Reserved (0 tables)_                             | Phase 06 & Phase 13        |

---

## 2. Permitted Cross-Schema Foreign Key & Read Dependencies (Acyclic DAG)

Cross-schema dependencies MUST stay strictly acyclic and respect the **Single Central Accounting Engine** invariant:

| Source Schema | May Reference (FK / Read)                                                                                                          | Strictly Prohibited Dependencies                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `platform`    | Self only (`tenants` -> `companies` -> `branches` -> future `users/memberships/approvals`)                                         | MUST NOT depend on `accounting`, `travel`, `airlines`, `finance`, `business`, `reporting`                                            |
| `config`      | `platform`                                                                                                                         | MUST NOT depend on operational schemas (`travel`, `airlines`, `finance`, `business`)                                                 |
| `accounting`  | `platform`, `config`                                                                                                               | MUST NOT hold hard FKs into `travel`, `airlines`, `business`, or `reporting` (uses polymorphic `source_module` + `source_id` + hash) |
| `travel`      | `platform`, `config`, `accounting` (read journal ref), `airlines` (carrier master)                                                 | MUST NOT directly write `accounting.journal_*` or `accounting.gl_*`                                                                  |
| `airlines`    | `platform`, `config`, `accounting` (read journal ref), `travel` (ticket linkage)                                                   | MUST NOT directly mutate `accounting` ledger rows                                                                                    |
| `finance`     | `platform`, `config`, `accounting` (read journal ref), `travel`, `airlines`                                                        | MUST NOT directly mutate `accounting` ledger rows                                                                                    |
| `business`    | `platform`, `config`, `accounting` (read journal ref), `finance` (AP/bank link), `travel`                                          | MUST NOT directly mutate `accounting` ledger rows                                                                                    |
| `assets`      | `platform`, `config`, `accounting` (read journal ref), `finance`                                                                   | MUST NOT directly mutate `accounting` ledger rows                                                                                    |
| `compliance`  | `platform`, `config`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`                                          | Failed MyInvois/tax submission MUST NEVER delete or alter posted `accounting` journals                                               |
| `audit`       | `platform` (scope/actor refs; loose entity references so audit records survive draft deletions)                                    | Append-only logs MUST NOT cascade-delete when operational drafts change                                                              |
| `integration` | `platform` (tenant/company scoping); event payloads carry immutable IDs + SHA-256 hashes                                           | MUST NOT bypass domain modules to mutate `accounting` directly                                                                       |
| `reporting`   | Read-only projections from `platform`, `config`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance` | Strictly **read-only** against operational/GL schemas; consolidation eliminations live exclusively in `reporting`                    |

---

## 3. Entity Ownership Scope Classification

Not every table carries the exact same ownership columns. Every table MUST be classified explicitly into one of six ownership tiers before its migration is approved:

| Scope Tier                    | Ownership Columns                                                                                       | Example Entities                                                                                                                           | RLS / Access Policy                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| **1. Global Reference**       | None (immutable ISO/platform catalogue)                                                                 | Future `config.iso_currencies` (global ISO codes)                                                                                          | Read-only to `erp_app_runtime`; write-only via migrations/platform admin                           |
| **2. Platform / Tenant Root** | `id` (is the tenant)                                                                                    | **`platform.tenants`**                                                                                                                     | `id = platform.current_tenant_id()`                                                                |
| **3. Tenant-Scoped**          | `tenant_id`                                                                                             | **`platform.companies`**, future `platform.tenant_memberships`, `platform.users_tenant_profiles`                                           | `tenant_id = platform.current_tenant_id()` (+ optional company scope where applicable)             |
| **4. Company-Scoped**         | `tenant_id`, `company_id` (composite FK -> `platform.companies(tenant_id, id)`)                         | **`platform.branches`**, future `accounting.chart_of_accounts`, `accounting.journal_headers`, `finance.ar_invoices`, `airlines.bsp_cycles` | `tenant_id = platform.current_tenant_id() AND platform.matches_optional_company_scope(company_id)` |
| **5. Branch-Scoped**          | `tenant_id`, `company_id`, `branch_id` (composite FK -> `platform.branches(tenant_id, company_id, id)`) | Future `finance.cash_registers`, `finance.cashier_shifts`, branch stock locations                                                          | Tenant + company + Phase 03 branch membership scope                                                |
| **6. User / Restricted PII**  | `tenant_id`, `company_id`, `user_id` / `employee_id`                                                    | Future `business.employees`, `business.payroll_run_items`                                                                                  | Tenant + company RLS + dedicated HR/Payroll RBAC guard                                             |

---

## 4. Future Intercompany Transactions Without Weakening Tenant Isolation

When one tenant operates multiple legal companies (e.g., Company A and Company B under Tenant X):

1. Both legal companies share the same `tenant_id` (`Tenant X`), preserving hard tenant isolation across SaaS customers.
2. Each legal company posts its own balanced local journal in `accounting.journal_headers` tagged with its own `company_id` plus a shared `intercompany_group_ref` UUID and `counterparty_company_id` (validated by composite FK `(tenant_id, counterparty_company_id) REFERENCES platform.companies(tenant_id, id)` so intercompany links can NEVER cross tenant boundaries!).
3. Reciprocal eliminations execute exclusively in the `reporting` consolidation layer (Phase 13) without mutating either company's statutory ledger.
