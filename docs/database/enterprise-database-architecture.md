# Enterprise Database Architecture

> **Primary Database:** Single physical PostgreSQL 17+ database hosted on Supabase (`ap-southeast-1` Singapore recommended for Malaysian travel operations), replacing all earlier Neon, AWS RDS, and C#/EF Core proposals.
> **ORM & SQL Strategy:** Prisma `7.10.1` (`@prisma/adapter-pg`, GA `multiSchema`, multi-file `prisma/` schema folder) for master data, standard transactional models, and authoritative migration history; parameterised native PostgreSQL SQL (`Prisma.sql` / `pg`) for GL, trial balance, ageing, reconciliation, consolidation, and bulk queries.
> **Scope Boundary (Phase 02):** Establishes all 12 migration-controlled logical schemas, restricted 3-role privilege boundaries, fail-closed RLS helpers, and the 3 initial platform tables (`platform.tenants`, `platform.companies`, `platform.branches`). Operational and financial tables belong strictly to Phases 03–13.

---

## 1. Architectural Principles

1. **One Authoritative Physical Database:** All financial, operational, compliance, audit, and integration data live inside a single ACID PostgreSQL database so double-entry journal posting, subledger allocation, wallet/credit locking, and transactional outbox publishing commit atomically without distributed 2-phase commit complexity.
2. **Logical Modularisation via 12 Schemas:** Rather than dumping 100+ ERP tables into Supabase's default `public` schema, tables are partitioned logically across 12 purpose-built PostgreSQL schemas (`platform`, `config`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`).
3. **Defence-in-Depth Multi-Tenancy:** Every tenant-owned record carries `tenant_id` (and `company_id` / `branch_id` where scoped), enforced simultaneously by:
   - Backend-resolved security context (Phase 03 Supabase JWT `sub` + membership lookup — zero trust in client headers),
   - Composite ownership foreign keys (`(tenant_id, company_id) REFERENCES platform.companies(tenant_id, id)`), and
   - Fail-closed PostgreSQL Row Level Security (`ENABLE` + `FORCE ROW LEVEL SECURITY`) executed under restricted `erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS`).
4. **Prisma Schema Folder Organisation (`packages/database/prisma/`):**
   ```text
   packages/database/
   ├── prisma/
   │   ├── schema.prisma               # Generator + datasource + 12 logical schemas
   │   ├── models/
   │   │   └── platform.prisma         # Phase 02 initial models (Tenant, Company, Branch)
   │   └── migrations/
   │       ├── migration_lock.toml
   │       ├── 20261128073000_phase02_init_schemas_and_platform/migration.sql
   │       └── 20261128073100_phase02_rls_helpers_and_grants/migration.sql
   ├── src/
   │   ├── connection.ts               # Managed pg.Pool, URL inspection, TLS & timeout budgets
   │   ├── health.ts                   # Bounded SELECT 1 readiness probe + error sanitization
   │   ├── tenant-context.ts           # Native pg withTenantTransaction + UncertainTransactionCommitError
   │   ├── prisma-transaction-contract.ts # createPrismaClient, Prisma.sql executeUnifiedPrismaTenantTransaction
   │   ├── seed/dev-seed.ts            # Environment-gated synthetic local dev seed
   │   └── index.ts
   ├── prisma.config.ts                # Prisma 7 CLI config targeting DIRECT_DATABASE_URL (+ optional local shadow)
   └── package.json
   ```
   - **Rule for Future Phases:** Do NOT create empty `.prisma` files for unimplemented modules. Introduce `models/iam.prisma` (Phase 03), `models/config.prisma` & `models/accounting.prisma` (Phases 04–06), `models/travel.prisma` (Phase 08), `models/airlines.prisma` (Phase 09), etc., only in the phase that owns their tables.

---

## 2. Primary Key & Identifier Strategy (UUIDv7 ADR Summary)

| Dimension                       | UUIDv4 (`gen_random_uuid()`)                                               | UUIDv7 (RFC 9562 — **Selected**)                                                                           |
| ------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **PostgreSQL 17 Support**       | Built-in (`gen_random_uuid()`, no extension)                               | Standard `UUID` column type (`@db.Uuid`); zero extensions required (native PG `uuidv7()` arrives in PG 18) |
| **Prisma `7.10.1` Support**     | `@default(uuid(4))`                                                        | Native **`@default(uuid(7))`** built into Prisma Client                                                    |
| **B-Tree Index Locality**       | Random distribution causes page splits & WAL amplification at 1M–10M+ rows | 48-bit millisecond timestamp prefix gives monotonically increasing inserts and compact B-tree pages        |
| **Distributed / Outbox Safety** | Globally unique                                                            | Globally unique with 74 bits of cryptographic randomness                                                   |
| **Security & Exposure**         | Non-sequential                                                             | Non-guessable (74 random bits); never exposes integer row counts                                           |

- **Authoritative Standard:**
  1. All internal entity primary keys use PostgreSQL `UUID` (`@db.Uuid`), generated via Prisma **`@default(uuid(7))`** (RFC 9562 time-ordered UUIDv7). No third-party PostgreSQL extension (`uuid-ossp`, `pg_uuidv7`) is required.
  2. Direct SQL migrations/inserts pass explicit UUIDs from the application layer (or may call built-in `gen_random_uuid()` strictly in test/seed SQL where ordering is immaterial).
  3. **Strict Separation from Business Document Numbers:** Human-readable references (`tenants.code`, `companies.code`, `branches.code`, and future `journal_number`, `invoice_number`, `receipt_number`, `ticket_number`, `voucher_number`) are **NEVER** primary keys — they are company/tenant-scoped unique columns generated by controlled numbering sequences (`config` schema in Phase 04).
  4. **Idempotency & External References:** External integration keys (Sabre PNR/ticket numbers, Flyseri order IDs, BSPlink file SHA-256 hashes, webhook delivery IDs, HTTP `Idempotency-Key` values) are stored in dedicated unique constraints separate from internal `id UUID` primary keys.

---

## 3. Date, Time & Multi-Currency Storage Standard

1. **System Event Timestamps:** Always `TIMESTAMPTZ(6)` stored in **UTC** (`created_at`, `updated_at`, `posted_at`, `approved_at`, `occurred_at`).
2. **Business & Accounting Dates:** Always PostgreSQL `DATE` (calendar date in the legal company's operating timezone, initially `Asia/Kuala_Lumpur`). Never store accounting dates as UTC timestamps that shift calendar days across midnight (`+08:00` vs `UTC`).
3. **Eight Distinct Temporal Concepts (Preserved Across Phases 04–12):**
   `transaction_date`, `accounting_date`, `document_date`, `posting_timestamp` (`TIMESTAMPTZ`), `settlement_date`, `created_at` (`TIMESTAMPTZ`), `updated_at` (`TIMESTAMPTZ`), and `financial_period_id` (FK to `config.accounting_periods`).
4. **Multi-Currency Readiness:**
   - Every legal company declares its immutable functional/base currency (`platform.companies.base_currency`, ISO-4217 3 uppercase letters, `MYR` initial default).
   - Never assume 2 minor-unit decimals for all currencies (`JPY` = 0, `MYR`/`USD`/`SGD` = 2, `KWD`/`BHD` = 3). Currency minor-unit metadata lives in `config.currencies` (Phase 04).
   - Financial transactions (Phase 05+) will store `transaction_currency`, `base_currency`, `settlement_currency`, `original_amount`, `exchange_rate` (`NUMERIC(20,10)`), `exchange_rate_source`, `exchange_rate_effective_date`, and `base_amount`.

---

## 4. Constraint, Lifecycle & Deletion Discipline

- **Referential Integrity:** Authoritative parent-child financial and organisational relationships use **`ON DELETE RESTRICT ON UPDATE RESTRICT`** (never `ON DELETE CASCADE` on tenants, companies, branches, accounts, journals, invoices, tickets, or audit records).
- **Allowed `CASCADE` Scope (Strictly Limited):** Only tightly owned draft child fragments that have zero independent financial meaning before posting (e.g., temporary unposted import staging lines) may ever consider `CASCADE`, and only when explicitly approved in migration review.
- **Lifecycle Separation (No Blanket Soft-Delete):**
  - Master records (`tenants`, `companies`, `branches`, future `accounts`, `customers`, `suppliers`): controlled status deactivation (`active` -> `suspended` / `inactive`).
  - Draft documents: explicit cancellation or controlled deletion strictly prior to posting.
  - Posted accounting journals & financial audit events: **immutable** — corrections use linked reversal journals, adjustment journals, credit notes, or debit notes; retention governed by Companies Act 2016 s245 (>= 7 years) and legal holds.
- **Optimistic Concurrency:** Mutable master entities include an integer `version` column (`DEFAULT 1`, `CHECK (version >= 1)`) for optimistic concurrency control (`WHERE id = $1 AND version = $2`), complemented by pessimistic `SELECT ... FOR UPDATE` row locks for contended financial state (wallets, credit limits, sequences, period closing).

---

## 5. Local vs Hosted Readiness Distinction

- **Phase 02 Local Readiness:** Verified end-to-end against local Docker PostgreSQL 17 (`postgres:17-alpine`) using non-superuser `erp_migrator`, restricted `erp_app_runtime`, real Prisma 7 migrations, RLS tests, and local `pg_dump`/`pg_restore`.
- **Hosted Supabase Readiness:** Fully documented in [supabase-provisioning-runbook.md](./supabase-provisioning-runbook.md) (`travel-accounting-erp-dev`, Singapore), **NOT YET PROVISIONED OR EXECUTED** pending separate explicit project-owner authorisation.
