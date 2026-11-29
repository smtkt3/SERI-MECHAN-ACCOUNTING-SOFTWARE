# Phase 04 Completion Report — Enterprise Financial Configuration, Fiscal Calendar & Chart of Accounts

> **Repository:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Date:** 29 November 2026
> **Execution Mode:** Strictly **Local-First** (Docker PostgreSQL 17 / Testcontainers). Zero remote Phase 04 migrations deployed to hosted Supabase (`travel-accounting-erp-dev`, `pnipvspmywinnbnwzhkf`); `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`) strictly untouched; zero GitHub pushes.

---

> **Historical checkpoint:** This report predates Phase 04A. Current precision, test and deployment guidance is in the [development status](./current-development-status.md).

## 1. Executive Summary

Phase 04 establishes the complete financial configuration, policy governance, fiscal calendar, ISO 4217 currency registry, historical foreign-exchange rate management, exact decimal mathematics (`@erp/financial-math`), hierarchical Chart of Accounts, illustrative Malaysian travel agency COA starter template, provider-neutral CSV import/export, control-account bindings, Phase 05+ posting configuration registry, document numbering policies, analytical financial dimensions, and append-only financial configuration audit trail across the approved **Node.js `24.18.0` / TypeScript `6.0.3` / NestJS `12.x` / Fastify `5.x` / Prisma `7.10.1` / PostgreSQL `17` / Decimal.js `10.6.0`** stack.

All **116 local automated tests** (**79** unit + AST architecture guardrail tests + **37** real PostgreSQL 17 Testcontainers / Fastify 5 E2E integration tests) pass with **0 failures and 0 skipped tests**, preserving all 100 prior local tests and adding 16 net-new Phase 04 test suites. Both production Docker images (`travel-erp-api:phase04` and `travel-erp-worker:phase04`) build cleanly with zero `devDependencies`, `pnpm audit --prod` reports **0** vulnerabilities, and `AGENTS.md` / `.agents/rules/*.md` remain strictly under `24,000` bytes.

No Phase 05 journal posting, general ledger balances, opening balances, year-end closing entries, tax calculations, or frontend screens were built. All 11 statutory Malaysian accounting decisions (`ACC-01`–`ACC-11`) remain honestly open pending qualified Malaysian Chartered Accountant sign-off.

---

## 2. Phase 03A Checkpoint Commit Hash

- **Local Git Commit Hash:** `87b967c0a34e70c3750880144703e1369e346a4b` (`87b967c`)
- **Commit Message:** `chore(security): complete Phase 03A IAM hardening and hosted Supabase dev verification`
- **Git Hygiene:** Zero remote repositories configured (`git remote -v` empty), zero `.env*` / `.certs/*` tracked (only `.env.example`), zero secrets detected across all 87 Phase 04 working-tree files (`SECRET_HITS=0`).

---

## 3. Architecture Implementation

- **Monorepo Packages:** Created `@erp/financial-math` (`packages/financial-math/`), extended `@erp/permissions` (`65` total permissions), extended `@erp/contracts` (`packages/contracts/src/accounting.ts`), extended `@erp/database` multi-file Prisma schema (`config.prisma`, `accounting.prisma`, `audit.prisma`, `platform.prisma`).
- **Vertical-Slice Clean Architecture (`apps/api/src/modules/accounting/`):** Implemented 12 cohesive vertical slices (`financial-configuration`, `financial-years`, `accounting-periods`, `currencies`, `exchange-rates`, `chart-of-accounts`, `account-templates`, `account-import`, `control-accounts`, `posting-configuration`, `document-numbering`, `financial-dimensions`) plus `shared/` domain policies & atomic audit writer, registered in `AccountingModule` -> `AppModule`.
- **Enhanced AST Boundary Guardrails:** Extended `tests/architecture/dependency-boundaries.test.ts` to verify Clean Architecture / DDD layer boundaries (`domain` pure, `application` no Fastify/Prisma, `presentation` no Prisma/infrastructure) recursively across every vertical slice under `apps/api/src/modules/`.

---

## 4. Database Models Created (16 New Tables -> 31 Total Application Tables)

- **`config` Schema (`7` models in `packages/database/prisma/models/config.prisma`):**
  1. `config.currencies` (global ISO 4217 catalog)
  2. `config.company_financial_profiles`
  3. `config.accounting_policy_versions`
  4. `config.company_currencies`
  5. `config.exchange_rates`
  6. `config.document_numbering_policies`
  7. `config.financial_dimensions`
- **`accounting` Schema (`8` models in `packages/database/prisma/models/accounting.prisma`):** 8. `accounting.financial_years` 9. `accounting.accounting_periods` 10. `accounting.accounts` 11. `accounting.account_templates` (global catalog) 12. `accounting.account_template_items` (global catalog) 13. `accounting.account_template_applications` (idempotent apply log) 14. `accounting.control_account_mappings` 15. `accounting.posting_account_mappings`
- **`audit` Schema (`1` new model in `packages/database/prisma/models/audit.prisma`):** 16. `audit.financial_configuration_events` (append-only financial master-data audit trail)

---

## 5. New Migration Files (Forward-Only; Zero Prior Migrations Rewritten)

All 5 previously deployed migrations (`01`–`05`) remain byte-for-byte untouched. Two new forward-only migrations were created and verified locally:

1. `packages/database/prisma/migrations/20261129040000_phase04_financial_config_calendar_coa/migration.sql` — 16 tables, enums, composite ownership FKs (`ON DELETE RESTRICT`), `CHECK` constraints, 14 ISO 4217 currencies, 89-account illustrative Malaysian travel COA template (`is_accountant_approved = false`), and reconciled 65-permission / 15-system-role sync.
2. `packages/database/prisma/migrations/20261129040100_phase04_financial_rls_triggers_and_grants/migration.sql` — 10 zero-extension advisory-locked integrity/immutability triggers (PG 17.12 compatible without `btree_gist`), `ENABLE + FORCE ROW LEVEL SECURITY` on all 13 company-scoped tables, least-privilege `erp_app_runtime` grants, and explicit `REVOKE ALL` from `PUBLIC`, `anon`, and `authenticated`.

---

## 6. Company Financial Profile Implementation

- **Single Source of Truth:** `platform.companies` remains the sole authoritative owner of `base_currency` and `timezone`; `config.company_financial_profiles` extends company financial settings without duplicating or contradicting base currency.
- **Unconfigured Defaults:** Newly initialized profiles strictly default to `accountingFramework = 'unconfigured'`, `financialYearEndMonth = null`, `financialYearEndDay = null`, `fxRatePolicy = 'unconfigured'`, `principalVsAgentPolicy = 'unconfigured'`, `configurationStatus = 'draft'`, `professionalApprovalStatus = 'unapproved'`.
- **Readiness Endpoint (`GET /api/v1/accounting/configuration/readiness`):** Separately reports `technicallyConfigured`, `professionallyApproved`, and `readyForFuturePosting` (`technicallyConfigured && professionallyApproved`) alongside structured blocking issues and warnings.

---

## 7. Accounting Policy Configuration

- **Versioned Effective-Dated Snapshots (`config.accounting_policy_versions`):** Submitting a draft profile (`POST /api/v1/accounting/configuration/submit`) creates a numbered snapshot (`pending_approval`). Independent approval (`POST /api/v1/accounting/configuration/approve`) requires `accounting.configuration.approve`, MFA `aal2`, and `approverUserId !== createdByUserId` (enforced in both `@erp/permissions` SoD and PostgreSQL `CHECK` constraint).
- **Immutability:** Once `approved` or `superseded`, trigger `config.protect_approved_policy_version` rejects silent mutations (`SQLSTATE 42501`), allowing only controlled supersession (`approved -> superseded` with `effective_to`) when a new policy version is independently approved.

---

## 8. Financial Year and Period Implementation

- **Zero-Extension Non-Overlapping Enforcement:** Read-only check of hosted `pnipvspmywinnbnwzhkf` (`PG 17.12`) confirmed `btree_gist` is not installed (`installed_version = null`). Advisory-locked triggers (`pg_advisory_xact_lock` + built-in `daterange && daterange`) enforce strictly non-overlapping financial years (`accounting.financial_years`) and non-overlapping ordinary accounting periods strictly bounded within their parent financial year (`accounting.accounting_periods`) with zero PG extensions.
- **Calendar Accuracy & Idempotency:** Verified leap-year `2024-02-29`, non-calendar Malaysian FYE (`2026-07-01..2027-06-30`), short transition years, optional adjustment periods, and row-locked (`FOR UPDATE`) idempotent monthly period generation (`POST /financial-years/:id/generate-periods`).
- **Controlled Lifecycle & SoD Reopen:** Supports `draft -> open -> soft_locked -> hard_locked`, explicitly blocks premature `closed` transitions (`409 PERIOD_CLOSING_WORKFLOW_REQUIRED` / `YEAR_END_CLOSING_WORKFLOW_REQUIRED`), and enforces MFA `aal2`, mandatory audit reason (`>= 10` chars), and verified active independent tenant `approverUserId !== actorUserId` on period reopen.

---

## 9. Currency Registry

- **Global ISO 4217 Catalog (`config.currencies`):** Seeded with **14** active currencies (`MYR`, `BDT`, `USD`, `SGD`, `EUR`, `GBP`, `JPY` [scale `0`], `AED`, `SAR`, `THB`, `IDR`, `CNY`, `KWD` [scale `3`], `AUD`), `SELECT`-only for `erp_app_runtime` (`GET /api/v1/accounting/currencies/catalog`).
- **Company Currencies (`config.company_currencies`):** Per-company activation for transaction, settlement, and reporting roles (`GET`/`PUT /api/v1/accounting/currencies`). Trigger `config.validate_company_currency` enforces match with `platform.companies.base_currency`, single active base currency, and blocks disabling the base currency (`409`).

---

## 10. Exchange Rate Implementation

- **Historical FX Registry (`config.exchange_rates`):** Stores `NUMERIC(20, 10) > 0`, `source <> target`, `quotation_convention`, `effective_date`, `rate_type` (`spot | closing | average | iata_roe | bank_contract`), `source`, and lifecycle (`draft -> approved -> superseded`).
- **Governance & Conversion (`GET /exchange-rates/convert`):** Requires both currencies enabled for the company; same-currency pairs resolve mathematically to exact `1.0000000000` without storing redundant rows; unapproved draft rates are never used in conversion; independent approval (`POST /exchange-rates/:id/approve` + Maker != Checker SoD + MFA `aal2`) locks `is_immutable = true` (protected by DB trigger); missing rates fail closed (`404 EXCHANGE_RATE_NOT_FOUND`); controlled reciprocal conversion (`allowInverse=true`) validated with strict safe boolean query parsing (`ExchangeRateConvertQuerySchema`). Future `ExternalFxRateProviderPort` contract is defined without connecting to any paid FX provider.

---

## 11. Decimal Mathematics Implementation (`@erp/financial-math`)

- **Isolated Decimal Engine:** Pinned `decimal.js@10.6.0` using isolated `Decimal.clone({ precision: 34, toExpNeg: -30, toExpPos: 30 })` (zero global mutation, zero IEEE-754 floating-point math).
- **Precision Profiles:** `MONEY` (`20,4`), `UNIT_PRICE` (`20,6`), `EXCHANGE_RATE` (`20,10`), `QUANTITY` (`18,6`), `RATE_FRACTION` (`10,6`). Rejects JS `number`/floats, `-0`, scientific notation, `NaN`, `Infinity`, integer overflow, and excess fractional precision; implements explicit `half_up` / `half_even` rounding at currency minor-unit boundaries (`0`/`2`/`3`/`4`) and reciprocal rate calculation. Verified by 5 unit tests in `packages/financial-math/tests/financial-math.test.ts` and E2E FX conversions.

---

## 12. Chart of Accounts Architecture

- **Company-Isolated Natural Codes:** Unique on `(tenant_id, company_id, code)` supporting numeric and alphanumeric codes (`1121`, `BS-1121.MYR`) so sibling legal companies independently use identical codes without conflict.
- **Full Classification & Attributes:** 5 root classes (`asset`, `liability`, `equity`, `income`, `expense`), validated reporting subcategories, `normal_balance` (`debit | credit`), `is_contra`, `is_posting_account`, `is_control_account`, optional `currency_code`, `reporting_group_code`, `external_account_ref`, `status` (`draft | active | inactive | archived`), `effective_from`/`to`, `has_posted_activity`, and optimistic lock `version`.
- **Recursive Tree Endpoint (`GET /api/v1/accounting/accounts/tree`):** Queries full hierarchical ordering using parameterised PostgreSQL `WITH RECURSIVE` inside the unified tenant transaction.

---

## 13. Account Hierarchy Constraints

Enforced atomically in PostgreSQL trigger `accounting.validate_account_hierarchy_and_lifecycle` with per-company `pg_advisory_xact_lock` plus composite self-FK `(tenant_id, company_id, parent_account_id)`:

- Cross-tenant and cross-company parent references are impossible.
- Only group accounts (`is_posting_account = false`) may parent child accounts.
- Child root `classification` MUST match parent `classification`.
- Self-parenting, multi-node cycles, and **concurrent reparenting races** (`Promise.all` `A -> B` and `B -> A`) are serialized and rejected (`422 COA_CYCLE_DETECTED`).
- Hierarchy depth strictly bounded `<= 8`.
- Converting a group with existing children to a posting account is blocked (`409`); deactivating an account referenced by active control/posting mappings is blocked (`409`); hard deletion is prohibited at the DB privilege layer (zero `DELETE`).

---

## 14. Travel Agency Template Account Count

- **Template Code & Version:** `MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0`
- **Total Accounts:** **89** structured accounts (`14` non-posting group headers, `75` posting accounts, `18` suggested control-account candidates, `3` explicit contra accounts: `1219`, `1590`, `4190`).
- **Governance Flag:** `is_accountant_approved = false` (explicitly unapproved starter template requiring Malaysian Chartered Accountant review).
- **Travel Accounting Separation:** Zero automatic gross ticket sales revenue account; separates `2210` B2B Agent Wallet Liabilities and `2220` Customer Advance Payments (Liabilities), `1310` Airline Deposits (Asset), `2110` IATA BSP Payable vs `2120` Direct Airline Payable, and agency commissions/service fees (`4110`–`4140`) vs policy-controlled `4150` Holiday Package Revenue.

---

## 15. Account Import and Export Verification

- **Dry-Run Validation (`POST /accounts/import/validate`):** Makes zero DB writes; validates required headers (`code`, `name`, `classification`, `reporting_subcategory`, `normal_balance`), bounds (`512 KiB`, `1,000` rows), rejects unknown classifications without guessing, catches batch duplicates, existing code conflicts, missing/posting parents, classification mismatches, cycles, depth `> 8`, and invalid currencies; topologically sorts parents before children.
- **Atomic Commit (`POST /accounts/import/confirm`):** Re-validates inside transaction snapshot; verified complete atomic rollback (`0` partial rows persisted) when any single row fails, and full commit + audit event on valid batches.
- **Formula-Safe CSV Export (`GET /accounts/export`):** Verified OWASP spreadsheet formula-injection neutralization (`=SUM(A1:A10)` exported safely as `'=SUM(A1:A10)` with RFC 4180 quoting).
- **Deferred Scope:** Excel (`.xlsx`) workbook import and historical opening-balance migration are explicitly documented for Phase 06+ (`docs/accounting/phase-04-financial-configuration-architecture.md` Section 5).

---

## 16. Control-Account Configuration

- **`accounting.control_account_mappings` (`GET`/`PATCH /api/v1/accounting/control-accounts`):** Supports all 20 travel & accounting control purposes (`trade_receivables`, `b2b_agent_receivables`, `trade_payables`, `agent_wallet_liabilities`, `customer_advances`, `iata_bsp_payable`, `direct_airline_payable`, `airline_deposits`, `airline_refunds_receivable`, `customer_refunds_payable`, `payment_gateway_clearing`, `bank_clearing`, `payroll_payable`, `statutory_liabilities`, `tax_payable`, `fx_gains`, `fx_losses`, `retained_earnings`, `suspense`, `opening_balance_clearing`).
- Validated by both application service and PostgreSQL trigger `accounting.validate_control_account_mapping`: rejects cross-company accounts, inactive/group accounts, and semantic classification violations (e.g., mapping `customer_advances` to `income` or `airline_deposits` to `expense` fails `422`).

---

## 17. Posting Configuration Foundation

- **`accounting.posting_account_mappings` (`GET`/`PATCH /api/v1/accounting/posting-configuration`):** Registers active company posting accounts for 14 Phase 05+ travel/operational events (`b2b_credit_ticket_sale`, `b2b_wallet_ticket_sale`, `b2c_card_payment`, `walk_in_cash_sale`, `airline_settlement`, `iata_bsp_remittance`, `agent_deposit`, `customer_refund`, `airline_refund`, `payroll`, `office_rent`, `fixed_asset_acquisition`, `depreciation`, `investment_income`).
- Enforces active posting account ownership via composite FK + DB trigger; no journal posting occurs in Phase 04, and Phase 05 will fail closed rather than defaulting to suspense.

---

## 18. Document Numbering Configuration

- **`config.document_numbering_policies` (`GET`/`POST`/`PATCH /api/v1/accounting/document-numbering`, `GET /:id/preview`):** Configures prefix, separator, padding (`4–12`), starting value, financial-year and branch-code tokens, and reset frequency (`never | yearly | monthly`) across 10 business document types with optimistic lock `version`.
- Verified non-consuming preview (`sequenceConsumed: false`; repeated calls return identical preview `INV-FY2027-000001`). Concurrency/rollback/gap-minimisation design (Phase 05+ row-locked counters vs non-transactional PostgreSQL sequences) is documented explicitly in `docs/accounting/phase-04-financial-configuration-architecture.md` Section 6.

---

## 19. Financial Dimensions

- **`config.financial_dimensions` (`GET`/`POST`/`PATCH /api/v1/accounting/dimensions`):** Company-scoped analytical dimensions (`cost_centre`, `profit_centre`, `sales_channel`, `product_line`, `project`) with JSONB metadata and optimistic locking, deliberately reusing `platform.branches` and `platform.departments` with zero organisational duplication.

---

## 20. Permission Registry Updates

- **Total Catalog:** Expanded from `44` to **65** permissions (`49` implemented, `16` reserved for Phase 05+).
- Promoted `accounting.coa.manage`, `accounting.period.lock`, and `accounting.period.reopen`; added 21 granular company-scoped accounting permissions (`accounting.configuration.*`, `accounting.financial_year.*`, `accounting.period.*`, `accounting.account.*`, `accounting.control_account.manage`, `accounting.posting_config.manage`, `accounting.currency.*`, `accounting.exchange_rate.*`, `accounting.document_numbering.manage`, `accounting.dimension.manage`) synced across `@erp/permissions` and Migration 06.
- Strict SoD preserved across all 15 system roles: `finance_controller` manages/drafts (zero `.approve`), `approving_officer` approves config & FX (zero `.manage`), `tenant_admin` & `company_admin` hold read-only visibility, `external_auditor` strictly `.read`-only.

---

## 21. MFA and Authorisation Results

- Every one of the **35** new `/api/v1/accounting/...` endpoints carries explicit `@RequirePermission(...)`; Phase 03 E2E OpenAPI route audit confirmed **0** accidentally unprotected endpoints across the entire API.
- Sensitive configuration mutations, approvals, period locks/reopens, COA updates/deactivations/imports, control/posting updates, currency toggles, and document numbering mutations strictly enforce `@RequireMfa()` (`aal2` — `aal1` rejected with `403 MFA_ASSURANCE_REQUIRED`) and `@RequireMinScope('company')`.
- `external_auditor` verified read access (`200`) and denied mutations (`403`); Maker != Checker SoD verified on policy approval, FX rate approval, and period reopen.

---

## 22. Financial Configuration Audit Events

- **`audit.financial_configuration_events` (`GET /api/v1/accounting/configuration/audit-events`):** Append-only company-scoped audit table capturing `actor_user_id`, `actor_subject`, `entity_type`, `entity_id`, `action`, `policy_version`, `previous_values`, `new_values`, `reason`, `correlation_id`, and `occurred_at` inside the **same** PostgreSQL transaction as every financial configuration mutation.
- Protected by `ENABLE + FORCE RLS`, `SELECT, INSERT` only runtime grants, and trigger `audit.prevent_financial_config_event_mutation` (direct runtime `UPDATE`/`DELETE` verified rejected with `permission denied`).

---

## 23. Database Privilege Verification

Verified directly via `information_schema.table_privileges` and live SQL probes as `erp_app_runtime` on PostgreSQL 17:

- **Zero `DELETE` grants** on all 16 new Phase 04 tables (and all 15 prior platform/audit tables).
- **`SELECT`-only** on 3 global Phase 04 reference catalogs (`config.currencies`, `accounting.account_templates`, `accounting.account_template_items`) + `platform.permissions` + `platform.users`.
- **`SELECT, INSERT`-only** on `audit.financial_configuration_events`, `audit.security_events`, and `accounting.account_template_applications`.
- **`SELECT, INSERT, UPDATE`** on remaining 11 company-scoped Phase 04 tables, strictly gated by `ENABLE + FORCE RLS`.
- **Zero grants** to `PUBLIC`, `anon`, or `authenticated` across all 12 logical schemas and all 10 new trigger functions.

---

## 24. Tenant and Company Isolation Results

- **Cross-Tenant Isolation:** Beta tenant controller attempting to read Alpha Company A1 COA denied (`403`); cross-tenant approver UUID on period reopen rejected (`422`).
- **Cross-Company Isolation:** Alpha Company A2 (`SGD`, `MFRS`) and Company A1 (`MYR`, `MPERS`) maintain completely isolated profiles, currencies, and COA codes; cross-company account ID in control-account mapping rejected (`422`); Company A2 controller accessing Company A1 rejected (`403`).
- **Branch-to-Company Escalation Blocked at BOTH Layers:** Branch Manager attempting company financial configuration mutation rejected at API layer (`403`), AND direct SQL `INSERT` into `accounting.accounts` under `scopeLevel: 'branch'` rejected by PostgreSQL `FORCE RLS` write policy (`current_scope_level() IN ('tenant', 'company')`).
- **Fail-Closed & Pool Hygiene:** Unscoped `erp_app_runtime` query on `accounting.accounts` returns `0` rows; transaction-scoped `SET LOCAL` never leaks across pooled connections.

---

## 25. Actual Automated Test Results

### Local Automated Tests (116 Total — 116 Passed, 0 Failed, 0 Skipped)

| Test Suite                                                                            | Category                          |  Passed | Failed | Skipped |
| ------------------------------------------------------------------------------------- | --------------------------------- | ------: | -----: | ------: |
| `@erp/config` (`env.schema.test.ts`)                                                  | Unit                              |      11 |      0 |       0 |
| `@erp/contracts` (`contracts.test.ts`)                                                | Unit                              |       7 |      0 |       0 |
| `@erp/financial-math` (`financial-math.test.ts`)                                      | Unit (Phase 04)                   |       5 |      0 |       0 |
| `@erp/database` (`database.test.ts`)                                                  | Unit                              |      13 |      0 |       0 |
| `@erp/observability` (`observability.test.ts`)                                        | Unit                              |       5 |      0 |       0 |
| `@erp/permissions` (`permissions.test.ts`)                                            | Unit (Updated Ph 04)              |       6 |      0 |       0 |
| `@erp/worker` (`worker-foundation.test.ts`)                                           | Unit                              |       4 |      0 |       0 |
| `@erp/api` (`accounting-domain.test.ts`, `jwt-verifier.test.ts`, `api-smoke.test.ts`) | Unit (+5 Phase 04)                |      20 |      0 |       0 |
| `tests/architecture/dependency-boundaries.test.ts`                                    | AST Guardrails                    |       8 |      0 |       0 |
| `tests/integration/postgres-foundation.integration.test.ts`                           | Real PG 17 (Ph 01C)               |       9 |      0 |       0 |
| `tests/integration/phase02-database-security.integration.test.ts`                     | Real PG 17 (Ph 02, 7 migrations)  |       7 |      0 |       0 |
| `tests/integration/phase03-iam-security.integration.test.ts`                          | Real PG 17 (Ph 03)                |       5 |      0 |       0 |
| `tests/integration/phase03-api-e2e.integration.test.ts`                               | Real PG 17 + Fastify E2E (Ph 03)  |       6 |      0 |       0 |
| `tests/integration/phase03a-security-remediation.integration.test.ts`                 | Real PG 17 + Fastify E2E (Ph 03A) |       4 |      0 |       0 |
| `tests/integration/phase04-financial-configuration.integration.test.ts`               | Real PG 17 + Fastify E2E (Ph 04)  |       6 |      0 |       0 |
| **Total Local Verified**                                                              |                                   | **116** |  **0** |   **0** |

> **Justified Regression Assertion Update (Section 34):** In `tests/integration/phase03a-security-remediation.integration.test.ts`, the catalog count query over `n.nspname IN ('platform', 'audit')` was updated from `15` to `16` to reflect the newly added append-only `audit.financial_configuration_events` table, with an explicit assertion verifying `['INSERT', 'SELECT']` runtime privileges on that table.
> **Real Bug Caught & Fixed During E2E:** `ExchangeRateConvertQuerySchema` originally used `z.coerce.boolean()` where `Boolean("false") === true`; caught by real HTTP E2E test (`allowInverse=false`) and fixed with explicit string-boolean union validation.

### Hosted Dev Smoke Tests (Reported Separately)

- **Not Re-Executed for Phase 04 Migrations:** Per Section 32, Migrations `06` and `07` have **NOT** been deployed to `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`). Prior Phase 03A Stage B hosted baseline (`2/2` smoke + `15/15` hosted E2E scenario groups on Migrations `01`–`05`) remains intact and untouched.

### Quality Gate Command Results

- `pnpm install --frozen-lockfile`: **PASS** (`0` issues; lockfile passed supply-chain policies across all 9 workspace projects).
- `pnpm prisma:validate`: **PASS** (`prisma` multi-file schema valid).
- `pnpm build`: **PASS** (8/8 packages).
- `pnpm typecheck` & `pnpm typecheck:root`: **PASS** (`0` errors).
- `pnpm lint`: **PASS** (`0` errors, `0` warnings).
- `pnpm format:check`: **PASS** (Prettier clean).

---

## 26. Migration Replay Results

- Verified cleanly inside `phase02-database-security.integration.test.ts` and `phase04-financial-configuration.integration.test.ts` against disposable Docker `postgres:17-alpine` instances:
  - Full 7-migration forward-only replay (`01` through `07`) executed strictly as non-superuser `erp_migrator` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) with **zero extensions**.
  - Re-running `prisma migrate deploy` confirmed idempotency (`No pending migrations to apply`).
  - `prisma migrate diff --from-config-datasource --to-schema ./prisma --exit-code` returned **`0` (zero schema drift)**.

---

## 27. Docker Verification

- **`travel-erp-api:phase04`** (`infrastructure/docker/api.Dockerfile`): Built cleanly via `turbo prune @erp/api --docker` (including `@erp/financial-math`) + `pnpm deploy --prod --no-optional` (`210` production entries verified). Verified inside running non-root `erp` container:
  - `GET /api/v1/health/live` -> **`200 OK`** with hardened CSP/COOP/CORP Helmet headers.
  - `GET /api/v1/health/ready` (DB unconfigured) -> **`503 Service Unavailable`** (strict fail-closed).
  - `DEV_COUNT=0` (zero `vitest`/`typescript`/`eslint` in final runtime image), `MATH=yes` (`@erp/financial-math/dist/index.js` present).
- **`travel-erp-worker:phase04`** (`infrastructure/docker/worker.Dockerfile`): Built cleanly (`110` production entries verified) and executed `WORKER_MODE=smoke` -> **exit code `0`**.

---

## 28. Dependency Security Results

- `pnpm audit --prod`: **0 known vulnerabilities** (`exit 0`).
- `pnpm audit --audit-level=high`: **0 high / 0 critical vulnerabilities** (`exit 0`; 2 dev-only moderate advisories inherited from dev tooling, excluded from production Docker images).
- Secret scan across all 87 Phase 04 modified/created files: **`0` secret hits**.
- Governance file size audit: `AGENTS.md` = `20,381` bytes (`< 24,000`), `.agents/rules/01..04` = `2,902`–`4,633` bytes each.

---

## 29. Remaining Accounting Policy Decisions (Professional Sign-Off Required)

All 11 company-specific Malaysian statutory decisions tracked in [phase-04-accounting-decision-register.md](../accounting/phase-04-accounting-decision-register.md) remain **OPEN — Gate B** for **Seri Mechan Travel Sdn. Bhd.** until formally signed off by a qualified MIA-registered Malaysian Chartered Accountant / tax adviser:

- `ACC-01` Reporting Framework (`MPERS` vs `MFRS`)
- `ACC-02` Statutory Financial Year-End & cutover date
- `ACC-03` Functional/presentation currency confirmation (`MYR` + any foreign subsidiaries)
- `ACC-04` Production Chart of Accounts & legacy software mapping (approval of customized COA vs illustrative 89-account starter template)
- `ACC-05` Statutory statement grouping & Principal vs Agent (Gross vs Net commission) revenue presentation policy
- `ACC-06` Mandatory control-account bindings (BSP vs Direct Airline, Customer Advances, B2B Wallets, SST, Payroll)
- `ACC-07` Monthly close cut-off calendar & Period 13 adjustment policy
- `ACC-08` Audit-trail & LHDN MyInvois document numbering format rules
- `ACC-09` Monetary rounding policy (`half_up` vs `half_even`) & cash 5-sen rounding if applicable
- `ACC-10` Official FX source policy (BNM / IATA ROE / bank contract) & period-end unrealised FX revaluation rules
- `ACC-11` Director / Finance Controller MYR approval thresholds & SoD tiers

---

## 30. Remaining Technical Risks

1. **Hosted Deployment Pending Approval:** Migrations `06` and `07` are verified locally on PG 17 and designed with zero extensions for hosted PG `17.12`, but remain unexecuted on `pnipvspmywinnbnwzhkf` until explicitly authorised.
2. **External FX Automation Deferred:** Automated BNM / IATA ROE FX rate ingestion adapters are intentionally deferred (only `ExternalFxRateProviderPort` contract is defined); manual dual-controlled entry/approval is active in Phase 04.
3. **Excel (`.xlsx`) & Opening Balance Cutover Deferred:** Provider-neutral CSV COA import/export is live; native `.xlsx` parsing (via isolated Worker Thread) and balanced opening trial balance cutover belong to Phase 06+.
4. **Sequence Counter Table Deferred to Phase 05:** Phase 04 governs numbering policies and non-consuming previews; row-locked atomic sequence counter allocation (`SELECT ... FOR UPDATE`) will be paired directly with Phase 05 journal/document posting transactions.

---

## 31. Hosted Supabase Migration Plan

Prepared in full in [phase-04-hosted-migration-plan.md](../database/phase-04-hosted-migration-plan.md) covering:

- Exact Migrations `06` and `07` SQL scope, 16 new tables, 10 zero-extension triggers, 13 `ENABLE + FORCE RLS` policies, 65-permission catalog sync, least-privilege `erp_app_runtime` grants, and zero `anon`/`authenticated` PostgREST exposure.
- PG `17.12` compatibility confirmation (`btree_gist` not required).
- Pre-deployment backup/checkpoint, `erp_migrator` deployment command over TLSv1.3 Supavisor Session Pooler (`:5432`), post-deployment drift/RLS/privilege audit queries, synthetic hosted dev smoke-test plan, and forward-only recovery posture.
- **Status:** Strictly **NOT EXECUTED** pending separate explicit user approval.

---

## 32. Phase 05 Prerequisites

Before starting **Phase 05 — Central Double-Entry Accounting Engine**:

1. Optionally approve and deploy Phase 04 Migrations `06` and `07` to `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`) and run synthetic hosted dev smoke verification.
2. Commit Phase 04 cleanly to local Git once reviewed/approved.
3. Phase 05 will consume Phase 04's `config.company_financial_profiles`, `accounting.accounting_periods` (row-locked `FOR SHARE` inside posting tx), `config.exchange_rates` (`approved` only), `accounting.accounts`, `accounting.control_account_mappings`, `accounting.posting_account_mappings`, `config.document_numbering_policies`, `config.financial_dimensions`, and `@erp/financial-math`.

---

## 33. Required User Actions

1. **Review Phase 04 Completion Report & Hosted Migration Plan** ([phase-04-hosted-migration-plan.md](../database/phase-04-hosted-migration-plan.md)).
2. **Decide on Hosted Dev Migration Deployment:** Explicitly authorise (or defer) deploying Migrations `06` and `07` to `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`).
3. **Decide on Local Git Checkpoint Commit:** Explicitly authorise committing the Phase 04 working tree to local Git before starting Phase 05.
4. **Schedule Chartered Accountant Gate B Workshop (Parallel Non-Blocking Track):** Engage a qualified Malaysian Chartered Accountant to sign off `ACC-01`–`ACC-11` for Seri Mechan Travel Sdn. Bhd. prior to production/pilot go-live (not required to proceed with synthetic local Phase 05 engineering).

---

## 34. Final Readiness Verdict

### Classification Summary

| Scope Item                                                                                                                                                                                                                                                                                                                                                                                                                   | Classification                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@erp/financial-math`, `@erp/contracts` (accounting), `@erp/permissions` (65 perms), Migrations `06`–`07`, 16 DB tables, 10 zero-extension triggers, 13 `FORCE RLS` policies, 12 vertical-slice API modules (35 secured endpoints), 89-account illustrative MY travel COA template, CSV validate/confirm/formula-safe export, 116 local automated tests, Docker API & Worker images, 12 Mermaid diagrams & architecture docs | **Implemented and verified**                                                                                                                                                                |
| Hosted Supabase (`pnipvspmywinnbnwzhkf`) deployment of Migrations `06` and `07`                                                                                                                                                                                                                                                                                                                                              | **Implemented but unverified** (migration plan prepared; deliberately not deployed without separate explicit user approval)                                                                 |
| Central Double-Entry Posting Engine, GL balances, opening balances, recurring journals, FX revaluation, year-end closing, Excel (`.xlsx`) import, automated BNM/IATA FX feed adapters, frontend workspace                                                                                                                                                                                                                    | **Planned** (Phases 05–07+)                                                                                                                                                                 |
| Seri Mechan Travel Sdn. Bhd. live company accounting policy & production COA activation                                                                                                                                                                                                                                                                                                                                      | **Blocked** (awaiting qualified Malaysian Chartered Accountant sign-off on `ACC-01`–`ACC-11`)                                                                                               |
| `btree_gist` PostgreSQL extension usage                                                                                                                                                                                                                                                                                                                                                                                      | **Deferred with justification** (replaced permanently by zero-extension advisory-locked `daterange` triggers verified compatible with hosted PG `17.12` under non-superuser `erp_migrator`) |

### Four Separate Formal Verdicts

1. **Local Phase 04 Technical Readiness:** **PASS — READY** (all 116 local tests passing with 0 failures and 0 skipped, zero schema drift on 7-migration replay, Docker API/worker builds verified, 0 production audit vulnerabilities, 0 secrets).
2. **Hosted Phase 04 Migration Readiness:** **READY FOR APPROVAL — NOT YET DEPLOYED** (zero-extension PG `17.12` compatibility verified; deployment plan prepared in `docs/database/phase-04-hosted-migration-plan.md`; strictly awaiting explicit user approval before running `prisma migrate deploy` on `pnipvspmywinnbnwzhkf`).
3. **Actual Company Financial Configuration Readiness (Seri Mechan Travel Sdn. Bhd.):** **NOT CONFIGURED (BY DESIGN)** (real company statutory framework, FYE, COA, control accounts, and tax/FX policies have deliberately NOT been fabricated or hardcoded).
4. **Professional Accounting Approval Status:** **PENDING QUALIFIED MALAYSIAN CHARTERED ACCOUNTANT SIGN-OFF** (`ACC-01`–`ACC-11` open; illustrative 89-account starter template explicitly marked `is_accountant_approved = false`).
