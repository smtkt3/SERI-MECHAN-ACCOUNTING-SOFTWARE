# Database Indexing & Query Performance Strategy

> **Discipline:** Every index incurs write amplification and storage overhead. Never blindly index every column. Every index MUST justify a concrete access pattern, ownership constraint, or uniqueness invariant — and small Phase 02 platform-table benchmarks MUST NOT be misquoted as proof of 1M–10M+ enterprise ledger performance.

---

## 1. Phase 02 Implemented Indexes & Explicit Justifications

| Table                | Index Name                           | Type / Columns                                     | Architectural Justification                                                                                                                                                  |
| -------------------- | ------------------------------------ | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform.tenants`   | `tenants_pkey`                       | Primary Key `(id)`                                 | O(log N) UUIDv7 point lookups & RLS `id = current_tenant_id()` evaluation                                                                                                    |
| `platform.tenants`   | `uq_tenants_code`                    | Unique `(code)`                                    | Prevents duplicate SaaS tenant slugs; fast slug lookup during onboarding                                                                                                     |
| `platform.tenants`   | `idx_tenants_status`                 | B-Tree `(status)`                                  | Supports platform-admin active/suspended tenant filtering                                                                                                                    |
| `platform.companies` | `companies_pkey`                     | Primary Key `(id)`                                 | O(log N) point lookup by company UUID                                                                                                                                        |
| `platform.companies` | `uq_companies_tenant_id_id`          | Composite Unique `(tenant_id, id)`                 | **Mandatory composite FK target** for `platform.branches` and all future company-scoped financial tables (`(tenant_id, company_id)`); serves tenant + company RLS predicates |
| `platform.companies` | `uq_companies_tenant_code`           | Composite Unique `(tenant_id, code)`               | Enforces unique company code within each tenant while allowing different tenants to reuse codes (e.g. `HQ`); supports tenant-scoped code lookups                             |
| `platform.companies` | `idx_companies_tenant_status`        | Composite B-Tree `(tenant_id, status)`             | Supports tenant-scoped active company list queries without full scan                                                                                                         |
| `platform.branches`  | `branches_pkey`                      | Primary Key `(id)`                                 | O(log N) point lookup by branch UUID                                                                                                                                         |
| `platform.branches`  | `uq_branches_tenant_company_id`      | Composite Unique `(tenant_id, company_id, id)`     | **Mandatory composite FK target** for Phase 03/08+ branch-scoped tables (`cash_registers`, `cashier_shifts`, branch inventory)                                               |
| `platform.branches`  | `uq_branches_tenant_company_code`    | Composite Unique `(tenant_id, company_id, code)`   | Enforces unique branch code per company (`KUL-HQ`, `PEN-01`)                                                                                                                 |
| `platform.branches`  | `idx_branches_tenant_company_status` | Composite B-Tree `(tenant_id, company_id, status)` | Leading `(tenant_id, company_id)` matches RLS filter + active branch dropdown queries                                                                                        |

---

## 2. Enterprise Indexing Guidelines for Future High-Volume Phases (Phases 04–13)

1. **Tenant/Company Leading Columns:** Always place `(tenant_id, company_id, ...)` first on multi-tenant B-tree indexes so PostgreSQL aligns index scans directly with RLS predicates (`tenant_id = platform.current_tenant_id()`).
2. **Foreign Key Indexes:** Always index referencing foreign key columns on child tables (PostgreSQL does NOT auto-index FK columns, causing slow parent deletes/checks and lock escalation without them).
3. **Cursor-Based Pagination:** Prefer deterministic keyset/cursor pagination on `(accounting_date DESC, id DESC)` or `(created_at DESC, id DESC)` backed by composite indexes — avoid deep `OFFSET` scans on million-row ledgers.
4. **Partial Indexes:** Use partial indexes for sparse active workflows (e.g., `CREATE INDEX idx_outbox_pending ON integration.outbox_events (available_at) WHERE status = 'pending';`, open AR/AP invoices `WHERE open_amount > 0`, unmatched bank/BSP exceptions `WHERE match_status = 'unmatched'`).
5. **Covering Indexes (`INCLUDE`):** Apply selectively on hot reporting lookups (e.g., `accounting.journal_lines (tenant_id, company_id, account_id, accounting_date) INCLUDE (base_debit_amount, base_credit_amount)`) ONLY after measuring `EXPLAIN (ANALYZE, BUFFERS)` on realistic synthetic datasets.
6. **No Premature Partitioning or Sharding:** Do NOT introduce table partitioning, sharding, read replicas, or separate analytics databases during Phases 02–06. Re-evaluate declarative time-range partitioning on `accounting.journal_lines` and `audit.financial_audit_events` only when real/synthetic 1M–10M+ load benchmarks (Phase 13) demonstrate measurable maintenance or query-plan benefit.

---

## 3. Mandatory `EXPLAIN (ANALYZE, BUFFERS)` Review Gate (Future Financial Reports)

Before releasing Phases 06–13 financial queries, engineers MUST capture and review `EXPLAIN (ANALYZE, BUFFERS)` query plans on realistic synthetic volumes (`>= 100k`–`1M` journal lines) for:

- General Ledger account activity & running balance (`R003`)
- Trial Balance & Adjusted Trial Balance (`R001`, `R002` — target `<= 3s` p95)
- AR & AP invoice due-date ageing (`R032`, `R051`)
- Flight ticket & IATA BSP three-way reconciliation (`R042`)
- Profit & Loss and Balance Sheet rollups (`R005`, `R006`)
