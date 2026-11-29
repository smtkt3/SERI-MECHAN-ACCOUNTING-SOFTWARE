# Phase 04 Implementation Plan — Enterprise Financial Configuration, Fiscal Calendar & Chart of Accounts

> **Project:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Phase 03A Checkpoint Baseline:** `87b967c0a34e70c3750880144703e1369e346a4b` (`87b967c`)
> **Execution Mode:** Strictly **Local-First** (Docker PostgreSQL 17 / Testcontainers). New Phase 04 Prisma migrations will NOT be deployed to hosted Supabase (`pnipvspmywinnbnwzhkf`) without separate explicit user approval.

---

## 1. Architectural Objectives & Scope Boundaries

Phase 04 establishes the complete financial master-data, accounting policy governance, fiscal calendar, multi-currency FX registry, hierarchical Chart of Accounts, travel-agency template, provider-neutral CSV migration, control-account, posting-registry, document-numbering, and analytical-dimension foundation required by the Phase 05 Central Double-Entry Accounting Engine.

### Explicitly In Scope (Phase 04)

- `@erp/financial-math` exact-decimal utility package using an **isolated `Decimal.clone(...)` constructor** (zero global mutation, zero IEEE-754 floating-point math).
- Reconciled Phase 04 permission registry (`+21` granular company-scoped accounting permissions + promotion of `accounting.coa.manage`, `accounting.period.lock`, `accounting.period.reopen`; strict Maker != Checker SoD separating `configuration.manage` from `configuration.approve` and `exchange_rate.manage` from `exchange_rate.approve`).
- Complete API-first Zod contracts and DTOs in `@erp/contracts`.
- Forward-only Prisma migrations **06** (DDL, 16 new tables across `config`, `accounting`, `audit`, composite ownership FKs, ISO 4217 currency catalog, illustrative 78-account Malaysian travel agency COA template, and Phase 04 permission catalog/role sync) and **07** (zero-extension concurrency-safe triggers for non-overlapping financial years/periods, COA cycle/depth/activity protection, policy/FX immutability, control/posting validation, append-only `audit.financial_configuration_events`, `ENABLE + FORCE RLS`, and least-privilege `erp_app_runtime` grants).
- Vertical-slice NestJS module `apps/api/src/modules/accounting/` with strict `domain/`, `application/`, `infrastructure/`, and `presentation/` boundaries verified by AST tests.
- Comprehensive unit, AST, and real PostgreSQL 17 Testcontainers + Fastify 5 E2E integration tests.

### Explicitly Out of Scope (Deferred to Phase 05+)

- Central double-entry journal posting engine, journal creation, GL balances, opening balances, historical transaction import, year-end closing entries, tax/SST/MyInvois calculation engine, frontend screens, paid FX providers, and remote deployment of Phase 04 migrations.

---

## 2. Hosted PostgreSQL 17 Compatibility Evaluation (`btree_gist` Finding)

Read-only inspection of `travel-accounting-erp-dev` (`PostgreSQL 17.12`, `pnipvspmywinnbnwzhkf`) confirmed:

- `btree_gist` is available (`default_version = 1.7`) but **`installed_version = null`**.
- Because `erp_migrator` is strictly `NOSUPERUSER NOCREATEDB NOCREATEROLE`, it cannot execute `CREATE EXTENSION btree_gist` on hosted Supabase without administrative intervention.
- **Selected Zero-Extension Design:** Enforce non-overlapping financial years, non-overlapping ordinary accounting periods, and cycle-free COA reparenting atomically inside PostgreSQL using **`BEFORE INSERT OR UPDATE` constraint triggers + transaction-scoped `pg_advisory_xact_lock(...)`** + built-in `daterange(...) && daterange(...)` + `CHECK` constraints. This requires **zero PostgreSQL extensions**, runs identically under non-superuser `erp_migrator` on local Docker PG 17 and hosted Supabase PG 17.12, and serializes concurrent `READ COMMITTED` writes safely without false races.

---

## 3. Authoritative Single Source of Truth & Policy Governance

- **No Conflicting Company Truth:** `platform.companies` remains the sole authoritative owner of `base_currency` and `timezone`. `config.company_financial_profiles` stores framework (`unconfigured` | `mpers` | `mfrs`), optional `reporting_currency_code`, FYE month/day (nullable — never hardcoding December), rounding mode, FX rate policy, principal-vs-agent policy (`unconfigured` by default — never treating gross ticket sales as revenue), configuration lifecycle status, professional approval status/reference, and `first_posting_locked_at`.
- **Unresolved Company Policies:** Seri Mechan Travel Sdn. Bhd.'s statutory decisions (`ACC-01`–`ACC-11` in [phase-04-accounting-decision-register.md](../accounting/phase-04-accounting-decision-register.md)) remain explicitly unconfigured/unapproved until a qualified Malaysian Chartered Accountant signs off. All local tests use synthetic company policies.
- **Readiness Gate:** `GET /api/v1/accounting/configuration/readiness` inspects profile completeness, professional approval status, active financial year & open period, enabled base currency, valid active COA, required control accounts, and posting mappings — accurately distinguishing technical configuration completeness from professional accountant approval.

---

## 4. Relational Schema Matrix (16 New Tables -> 31 Total Application Tables)

| Schema       | Table                            | RLS / Privilege Model                                                                                                                                                |
| ------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config`     | `currencies`                     | Global ISO 4217 reference (`SELECT` only for `erp_app_runtime`, zero tenant RLS)                                                                                     |
| `config`     | `company_financial_profiles`     | `ENABLE + FORCE RLS`, company-scoped, `SELECT/INSERT/UPDATE`                                                                                                         |
| `config`     | `accounting_policy_versions`     | `ENABLE + FORCE RLS`, immutable once `approved` (trigger), DB SoD check `approved_by <> created_by`                                                                  |
| `config`     | `company_currencies`             | `ENABLE + FORCE RLS`, partial unique active base currency, base currency cannot be disabled                                                                          |
| `config`     | `exchange_rates`                 | `ENABLE + FORCE RLS`, `NUMERIC(20,10) > 0`, `source <> target`, immutable once `approved`                                                                            |
| `config`     | `document_numbering_policies`    | `ENABLE + FORCE RLS`, optional branch scope, preview is strictly read-only                                                                                           |
| `config`     | `financial_dimensions`           | `ENABLE + FORCE RLS`, `cost_centre`/`profit_centre`/`sales_channel`/`product_line`/`project` (reuses `platform.branches` & `platform.departments`)                   |
| `accounting` | `financial_years`                | `ENABLE + FORCE RLS`, advisory-locked non-overlap trigger (`23P01`)                                                                                                  |
| `accounting` | `accounting_periods`             | `ENABLE + FORCE RLS`, advisory-locked within-FY + non-overlap ordinary period trigger                                                                                |
| `accounting` | `accounts`                       | `ENABLE + FORCE RLS`, composite self-FK `(tenant_id, company_id, parent_account_id)`, advisory-locked cycle/depth/classification/control/activity protection trigger |
| `accounting` | `account_templates`              | Global versioned template metadata (`SELECT` only for `erp_app_runtime`, `is_accountant_approved = false`)                                                           |
| `accounting` | `account_template_items`         | Global template account tree (`SELECT` only for `erp_app_runtime`, ~78 illustrative MY travel accounts)                                                              |
| `accounting` | `account_template_applications`  | `ENABLE + FORCE RLS`, `(tenant_id, company_id, idempotency_key)` uniqueness for atomic idempotent apply                                                              |
| `accounting` | `control_account_mappings`       | `ENABLE + FORCE RLS`, composite FK to company account + classification/active/posting trigger                                                                        |
| `accounting` | `posting_account_mappings`       | `ENABLE + FORCE RLS`, composite FK to company account + active/posting trigger (never substitutes suspense)                                                          |
| `audit`      | `financial_configuration_events` | `ENABLE + FORCE RLS`, append-only (`SELECT, INSERT` only + `BEFORE UPDATE OR DELETE` trigger)                                                                        |

---

## 5. Vertical-Slice Backend Architecture (`apps/api/src/modules/accounting/`)

```text
apps/api/src/modules/accounting/
├── accounting.module.ts
├── shared/
│   ├── domain/          (pure policies: scope assertions, CSV formula-injection guard, state machines)
│   └── infrastructure/  (atomic financial-configuration audit writer & Prisma repository helpers)
├── financial-configuration/  (domain, application, infrastructure, presentation)
├── financial-years/          (domain, application, infrastructure, presentation)
├── accounting-periods/       (domain, application, infrastructure, presentation)
├── currencies/               (domain, application, infrastructure, presentation)
├── exchange-rates/           (domain, application, infrastructure, presentation)
├── chart-of-accounts/        (domain, application, infrastructure, presentation)
├── account-templates/        (domain, application, infrastructure, presentation)
├── account-import/           (domain, application, infrastructure, presentation)
├── control-accounts/         (domain, application, infrastructure, presentation)
├── posting-configuration/    (domain, application, infrastructure, presentation)
├── document-numbering/       (domain, application, infrastructure, presentation)
└── financial-dimensions/     (domain, application, infrastructure, presentation)
```

AST guardrails in `tests/architecture/dependency-boundaries.test.ts` will be enhanced so Clean Architecture import rules (`domain` pure, `presentation` no Prisma/infrastructure, `application` no Fastify/Prisma) are enforced across **both** top-level modules and every vertical slice inside `apps/api/src/modules/accounting/`.
