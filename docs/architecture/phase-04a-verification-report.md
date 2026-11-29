# Phase 04A — Financial Integrity Verification, Remediation & Hosted Preflight Report

> **Repository:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation)
> **Audit Date:** 2026-11-29
> **Authoritative Local Checkpoint (Pre-04A):** `03b7453f2895fe59da167cfaf279e38c687f5a43` (`feat(accounting): implement financial configuration, fiscal calendar and chart of accounts`)
> **Hosted Dev Target Inspected (Read-Only):** `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, Region `ap-southeast-1`, PostgreSQL `17.12`, Plan `Free`)
> **Unrelated Project Status:** `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`) — **strictly untouched (zero access)**.
> **Section 14 Hosted Deployment Gate Status:** **STOPPED BEFORE HOSTED DEPLOYMENT.** Independent Phase 04A audit identified **6 material PostgreSQL-level financial-integrity and concurrency defects (`DB-01`–`DB-06`)** alongside **4 application/math/contract defects (`APP-01`–`APP-04`)**, requiring a new forward-only **Migration `08`** (`20261129040200_phase04a_financial_integrity_hardening`) while preserving Migrations `01`–`07` untouched. Under Section 14 governance, hosted deployment is **paused pending explicit user approval for the revised 3-migration set (`06` + `07` + `08`)**.

---

> **Historical checkpoint:** This report records the Migration 08 stage. The [final Phase 04A report](./codex-phase-04a-final-remediation-report.md) and revised hosted runbook govern current migration, locking and recovery procedures.

## 1. Executive Summary

An independent, deep financial-systems audit of the locally completed Phase 04 implementation uncovered **10 genuine material defects** (**7 HIGH**, **3 MEDIUM**, **0 CRITICAL**) spanning intermediate decimal truncation on max-precision operands, PostgreSQL `READ COMMITTED` multi-connection write-skew races (fiscal calendar boundary shrinking vs period creation; COA account deactivation vs active control/posting mapping creation), stale descendant `hierarchy_depth` after COA subtree reparenting, SQL-bypassable policy/FX approval metadata and company financial anchors (`base_currency`/`timezone`), silent draft `policyPayload` persistence drop, idempotency payload-mismatch silent replay on template application, unbound CSV dry-run/confirm payloads, missing `exchangeRateId`/`policyVersion` traceability on FX conversion, 32-bit advisory lock key collision risk, audit `TRUNCATE` defense-in-depth, and inaccurate starter-template counts in Phase 04 documentation.

All **10** findings have been **resolved and verified locally** without rewriting Migrations `01`–`07`, without requiring any PostgreSQL extensions, and without expanding database privileges:

- **Local Automated Regression:** **122 / 122 passed** (`80` unit + AST architecture tests and `42` real PostgreSQL 17 Testcontainers integration/E2E tests — **0 failed, 0 skipped**), including 6 brand-new targeted tests (1 new 80-digit precision suite + 5 new multi-connection PostgreSQL 17 concurrency, depth-cascade, policy, idempotency, FX, and audit-`TRUNCATE` tests).
- **8-Migration Local Replay & Drift Verification:** Full forward-only replay of Migrations `01`–`08` strictly as non-superuser `erp_migrator` passed cleanly with **`prisma migrate diff` = `0` drift**.
- **Production Docker Images:** Both `travel-erp-api:phase04a` (`DEV_COUNT=0`, `WORKING_PRECISION=80`, `/api/v1/health/live` -> `200`, `/api/v1/health/ready` -> `503`) and `travel-erp-worker:phase04a` (`WORKER_MODE=smoke` -> exit `0`) built and verified cleanly.
- **Dependency & Secret Security:** `pnpm audit --prod` = **0 vulnerabilities**; `pnpm audit --audit-level=high` = **0 high/critical**; secret scan across all 19 Phase 04A files = **0 hits**.
- **Hosted Supabase (`pnipvspmywinnbnwzhkf`):** Live read-only preflight **PASSED** (PostgreSQL `17.12`, TLSv1.3 `verify-full`, 5/5 SHA-256 checksum matches for Migrations `01`–`05`, 12 schemas owned by `erp_migrator`, 15 tables, `13 MB`, `16/60` connections, `btree_gist = null`). **Zero remote writes were executed** because Migration `08` triggers the mandatory Section 14 re-approval gate before deploying Migrations `06`, `07`, and `08`.

---

## 2. Phase 04 Checkpoint Commit Hash

Executed per Section 3 prior to Phase 04A remediations (strictly local; zero remote pushes; `git remote -v` empty):

- **Commit Hash:** `03b7453f2895fe59da167cfaf279e38c687f5a43` (`03b7453`)
- **Commit Message:** `feat(accounting): implement financial configuration, fiscal calendar and chart of accounts`
- **Scope:** `88` files changed (`+14,938 / -132` lines)
- **Hygiene Verified:** Zero `.env*`, zero `.certs/`, zero `dist/`, zero `generated/`, zero secrets staged.

All Phase 04A remediation changes currently reside cleanly in the local working tree on top of `03b7453` (`15` modified files, `4` new files — uncommitted pending user review).

---

## 3. Financial Integrity Findings

Every finding below was confirmed by direct code, SQL, and PostgreSQL concurrency inspection of commit `03b7453`:

| ID           | Severity   | Area                                                       | Confirmed Defect in Phase 04 Baseline (`03b7453`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Financial / Security Impact                                                                                                                                                                                                                           |
| ------------ | ---------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`DB-01`**  | **HIGH**   | COA & Control/Posting Concurrency                          | `accounting.validate_control_account_mapping()` and `accounting.validate_posting_account_mapping()` in Migration 07 did not acquire the shared `accounting_coa` advisory lock or `FOR KEY SHARE` on `accounting.accounts`.                                                                                                                                                                                                                                                                                                 | Under PostgreSQL `READ COMMITTED`, concurrent account deactivation (Conn A) and active control/posting mapping creation (Conn B) could BOTH commit via write-skew, leaving an active mapping pointing at an `inactive` account!                       |
| **`DB-02`**  | **HIGH**   | Policy, FX & Company Anchor DB Invariants                  | (a) No `CHECK` constraint blocked direct SQL `INSERT`/`UPDATE` of `status IN ('approved','superseded')` with `approved_by_user_id IS NULL` or `approved_at IS NULL` on `config.accounting_policy_versions` or `config.exchange_rates`; (b) no DB guard prevented concurrent dual `approved` policy versions or overlapping `[effective_from, effective_to]` ranges across `approved`/`superseded` versions; (c) no DB trigger prevented mutating `platform.companies.base_currency` or approved/posting-locked `timezone`. | Direct SQL or concurrent updates could violate dual-control auditability, create ambiguous overlapping policy timelines for Phase 05, or silently corrupt a company's base currency / timezone anchor.                                                |
| **`DB-03`**  | **HIGH**   | COA Hierarchy Depth Integrity                              | Reparenting a COA subtree checked `NEW.hierarchy_depth + subtree_max_rel_depth <= 8` on the moved node, but never updated stored `hierarchy_depth` on existing descendants in `accounting.accounts`. _(Note: an initial Migration 08 draft using `AFTER UPDATE OF "hierarchy_depth"` was also caught and fixed during PG 17 testing because PostgreSQL skips `UPDATE OF col` triggers when a `BEFORE UPDATE` trigger mutates `NEW.col` not listed in the SQL `SET` clause!)_                                               | Stale `hierarchy_depth` corrupted hierarchy display, indentation, reporting rollups, and subsequent depth calculations for reparented subtrees.                                                                                                       |
| **`DB-04`**  | **MEDIUM** | Schema Completeness & Audit Defense-in-Depth               | (a) `config.company_financial_profiles` lacked a `policy_payload JSONB` column, causing `PATCH /configuration` draft `policyPayload` fields to be silently dropped before submit; (b) `accounting.account_template_applications` lacked `request_hash`; (c) `audit.financial_configuration_events` and `audit.security_events` lacked statement-level `BEFORE TRUNCATE` defense-in-depth triggers.                                                                                                                         | Draft accounting notes/overrides lost prior to submission; template idempotency could not verify request-body equivalence; table-owner `TRUNCATE` was not blocked by a trigger defense layer.                                                         |
| **`DB-05`**  | **HIGH**   | Fiscal Calendar Multi-Connection Concurrency               | Migration 07 acquired `accounting_fy:...` in `validate_financial_year_no_overlap` and a **different** key `accounting_period:...` in `validate_accounting_period`.                                                                                                                                                                                                                                                                                                                                                         | Across two separate PostgreSQL connections under `READ COMMITTED`, shrinking an FY's `end_date` (Conn A) and inserting a period outside the new boundary (Conn B) could BOTH commit via write-skew, leaving an orphaned period outside its parent FY! |
| **`DB-06`**  | **MEDIUM** | Advisory Lock Key Space                                    | Migration 07 used 32-bit `hashtext(...)` for all `pg_advisory_xact_lock` keys.                                                                                                                                                                                                                                                                                                                                                                                                                                             | Birthday-paradox collision risk (~$2^{16} \approx 65\text{k}$ distinct company/key combinations) causes false cross-tenant lock contention at multi-tenant SaaS scale.                                                                                |
| **`APP-01`** | **HIGH**   | `@erp/financial-math` Precision                            | `FinancialDecimalBase` used `precision: 34`. Exact max-operand `MONEY(20,4) * EXCHANGE_RATE(20,10)` requires **40** significant digits, and chained 4-operand `QUANTITY(18,6) * UNIT_PRICE(20,6) * (1 + RATE(10,6)) * EXCHANGE_RATE(20,10)` requires up to **68** significant digits.                                                                                                                                                                                                                                      | Silent intermediate truncation on extreme max-precision or 4-operand chained calculations before final currency minor-unit rounding.                                                                                                                  |
| **`APP-02`** | **HIGH**   | Template Idempotency & CSV Import Binding                  | (a) Reusing an `Idempotency-Key` on `POST /account-templates/:id/apply` with a **different** `templateId` or `conflictStrategy` silently returned `201 { replayed: true }` instead of `409`; (b) CSV `/import/dry-run` produced no cryptographic digest binding for `/import/confirm`; (c) concurrent `/import/confirm` requests did not acquire the company COA lock upfront.                                                                                                                                             | Silent misapplication of the wrong COA template under key reuse; potential TOCTOU drift between previewed CSV rows and confirmed CSV payload.                                                                                                         |
| **`APP-03`** | **HIGH**   | Policy Approval Contract, Timezone Guard & FX Traceability | (a) `ApproveFinancialConfigurationRequestSchema` allowed `professionalApprovalStatus: 'approved'` with empty/absent `professionalApprovalRef`; (b) `PATCH /companies/:id` allowed changing `timezone` when an approved financial profile was active; (c) `GET /exchange-rates/convert` did not expose `exchangeRateId` or active `policyVersion`.                                                                                                                                                                          | Possible approval claiming external accountant sign-off without a reference ID; silent accounting-date timezone shifts; missing audit linkage on FX conversions consumed by Phase 05.                                                                 |
| **`APP-04`** | **MEDIUM** | Travel Template Count Discrepancy                          | Phase 04 completion report (`14/75/18/3`) and Migration 06 comment (`78`) misstated seeded `MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0` counts.                                                                                                                                                                                                                                                                                                                                                                                | Documentation inaccuracy vs authoritative SQL truth (`89` total = `18` groups, `71` posting, `20` control candidates covering 20/20 purposes, `3` contra).                                                                                            |

---

## 4. Remediation Results

All **10** confirmed findings are **Resolved and Verified Locally** via forward-only **Migration `08`** (`packages/database/prisma/migrations/20261129040200_phase04a_financial_integrity_hardening/migration.sql`, SHA-256 `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4`) and targeted application/package updates. Migrations `01`–`07` remain **100% byte-for-byte untouched**.

| ID           | Status                          | Exact Files Modified / Created                                                                                                                      | Live Verification Evidence                                                                                                                                                                                                                                                                                                  |
| ------------ | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`DB-01`**  | **Resolved & Verified (Local)** | `20261129040200_phase04a_financial_integrity_hardening/migration.sql`                                                                               | `phase04a-financial-integrity.integration.test.ts` Test 3 (2-connection concurrent deactivation vs control/posting mapping: strictly serialized, zero active mapping on inactive account)                                                                                                                                   |
| **`DB-02`**  | **Resolved & Verified (Local)** | `migration.sql` (Migration 08), `prisma-financial-configuration.repository.ts`, `financial-config-audit.writer.ts`                                  | `phase04a-financial-integrity.integration.test.ts` Tests 1 & 5 (blocks NULL approver `ck_policy_approved_metadata` / `ck_exchange_rates_approved_metadata`, blocks dual `approved` `23505`, blocks overlapping dates `POLICY_EFFECTIVE_DATE_OVERLAP`, blocks `platform.companies.base_currency` `42501` & `timezone` `409`) |
| **`DB-03`**  | **Resolved & Verified (Local)** | `migration.sql` (Migration 08 `AFTER UPDATE ON accounting.accounts WHEN (NEW.hierarchy_depth IS DISTINCT FROM OLD.hierarchy_depth)`)                | `phase04a-financial-integrity.integration.test.ts` Test 3 (reparenting 3-level subtree under depth-5 parent updates `SUB-G1=6`, `SUB-G2=7`, `SUB-LEAF=8`; depth-6 parent rejected `422`)                                                                                                                                    |
| **`DB-04`**  | **Resolved & Verified (Local)** | `migration.sql` (Migration 08), `config.prisma`, `accounting.prisma`, `contracts/src/accounting.ts`, `prisma-financial-configuration.repository.ts` | `phase04a-financial-integrity.integration.test.ts` Tests 1, 4 & 5 (`policyPayload` persisted across draft/submit/approve; `TRUNCATE` rejected for both `erp_app_runtime` and `erp_migrator`)                                                                                                                                |
| **`DB-05`**  | **Resolved & Verified (Local)** | `migration.sql` (Migration 08 unified `accounting_calendar` lock + parent FY `FOR KEY SHARE`)                                                       | `phase04a-financial-integrity.integration.test.ts` Test 2 (2-connection concurrent FY `end_date` shrink vs July period insert: strictly serialized, zero orphaned periods)                                                                                                                                                  |
| **`DB-06`**  | **Resolved & Verified (Local)** | `migration.sql` (Migration 08), `prisma-account-template.repository.ts`, `prisma-account-import.repository.ts`                                      | All advisory locks upgraded to 64-bit `hashtextextended(..., 0)`; verified across full 42-test PG 17 suite                                                                                                                                                                                                                  |
| **`APP-01`** | **Resolved & Verified (Local)** | `packages/financial-math/src/decimal.ts`, `packages/financial-math/tests/financial-math.test.ts`                                                    | `6/6` `@erp/financial-math` tests passing (`FINANCIAL_WORKING_PRECISION = 80`, exact 40-digit max product & 31-digit chained 4-operand calculation cross-checked with `BigInt`, repeating decimal `100/3*3`, overflow & div-by-zero rejection)                                                                              |
| **`APP-02`** | **Resolved & Verified (Local)** | `contracts/src/accounting.ts`, `prisma-account-template.repository.ts`, `coa-csv-validator.ts`, `prisma-account-import.repository.ts`               | `phase04a-financial-integrity.integration.test.ts` Test 4 (divergent `Idempotency-Key` -> `409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`; tampered CSV digest -> `409 IMPORT_PAYLOAD_DIGEST_MISMATCH`; concurrent CSV imports serialized cleanly)                                                                                   |
| **`APP-03`** | **Resolved & Verified (Local)** | `contracts/src/accounting.ts`, `prisma-platform.repository.ts`, `exchange-rate.port.ts`, `prisma-exchange-rate.repository.ts`                       | `phase04a-financial-integrity.integration.test.ts` Tests 1 & 4 (missing `professionalApprovalRef` -> `400`; timezone edit on approved profile -> `409 COMPANY_TIMEZONE_LOCKED_BY_FINANCIAL_PROFILE`; `/exchange-rates/convert` returns `exchangeRateId` & `policyVersion`)                                                  |
| **`APP-04`** | **Resolved & Verified (Local)** | `docs/accounting/phase-04-travel-template-coverage-matrix.md`, `phase04a-financial-integrity.integration.test.ts` Test 5                            | Programmatic SQL assertion verified exact `89 / 18 / 71 / 20 / 3` + `20` distinct `suggested_control_purpose` values                                                                                                                                                                                                        |

---

## 5. Decimal Mathematics Verification

Audited and hardened in [`packages/financial-math/src/decimal.ts`](../../packages/financial-math/src/decimal.ts) and [`packages/financial-math/tests/financial-math.test.ts`](../../packages/financial-math/tests/financial-math.test.ts) (`6/6` passed):

- **Isolated Precision Instance:** `FinancialDecimalBase = Decimal.clone({ precision: 80, rounding: Decimal.ROUND_HALF_UP, toExpNeg: -80, toExpPos: 80 })` — verified 100% immune to global `Decimal.set(...)` mutations.
- **ADR-010 Bounds Verified:** `MONEY(20,4)`, `UNIT_PRICE(20,6)`, `EXCHANGE_RATE(20,10)`, `QUANTITY(18,6)`, `RATE_FRACTION(10,6)`.
- **Exact Intermediate Products Verified (Independently Cross-Checked via `BigInt`):**
  - Max `MONEY` (`9999999999999999.9999`) $\times$ Max `EXCHANGE_RATE` (`9999999999.9999999999`) = exact 40-digit string `99999999999999999998000000.00000000000001` (zero truncation; previous 34-digit config would have truncated the trailing 6 digits).
  - Chained 4-operand `calculateChainedLineAmount` (`123.456789 * 9876.543211 * 1.08 * 4.4725123456`) = exact `5889728.138810055545313436257792` -> single final rounding to `5889728.14` (`half_up`, scale `2`).
  - Repeating decimal `(100.00 / 3) * 3` cleanly restores `100.00` (`half_up`, scale `2`) and `100.0000` (`half_even`, scale `4`).
- **Boundary & Abuse Rejections Verified:** JS `number` floats, `-0`, `-0.00`, scientific notation (`1e5`), division by zero, exchange rate $\le 0$, same-currency rate $\ne 1$, excess scale, and PostgreSQL `NUMERIC(20,4)` overflow are all strictly rejected.
- **Zero JS Float Arithmetic Confirmed:** Static audit and AST boundary checks confirmed zero JS float arithmetic on authoritative financial paths across `apps/api/src/modules/accounting/`.

---

## 6. Financial Calendar Concurrency Results

Verified on real PostgreSQL 17 (`phase04-financial-configuration.integration.test.ts` Test 2 + `phase04a-financial-integrity.integration.test.ts` Test 2):

- **Shared 64-Bit Lock (`DB-05`, `DB-06`):** Both `accounting.validate_financial_year_no_overlap` and `accounting.validate_accounting_period` now acquire `pg_advisory_xact_lock(hashtextextended('accounting_calendar:' || tenant_id || ':' || company_id, 0))` plus `FOR KEY SHARE` on the parent `accounting.financial_years` row.
- **Multi-Connection Write-Skew Elimination Proven:** Two concurrent PostgreSQL connections simultaneously attempted to (A) shrink `FY2026-CONC` `end_date` from `2026-12-31` to `2026-06-30` and (B) insert an ordinary period `2026-07-01..2026-07-31`. PostgreSQL deterministically serialized the transactions so **at most one succeeded and the invariant (`every period strictly contained within parent FY dates`) held 100% after commit**.
- **Calendar Edge Cases Verified:** Leap-year February (`2028-02-29`), non-calendar financial years (`2026-07-01..2027-06-30`), concurrent overlapping FY creation, idempotent 12-period generation, non-overlapping ordinary period boundaries, Period 13 adjustment periods, and Maker != Checker SoD + MFA `aal2` on period reopen.

---

## 7. Chart of Accounts Hierarchy Verification

Verified on real PostgreSQL 17 (`phase04-financial-configuration.integration.test.ts` Test 4 + `phase04a-financial-integrity.integration.test.ts` Test 3):

- **Automatic Subtree Descendant Depth Cascade (`DB-03`):** Trigger `trg_accounts_sync_descendant_depths` (`AFTER UPDATE ON accounting.accounts FOR EACH ROW WHEN (NEW.hierarchy_depth IS DISTINCT FROM OLD.hierarchy_depth)`) cascades exact depth recalculation to every child and grandchild on reparenting:
  - Reparenting a 3-level subtree (`SUB-G1 -> SUB-G2 -> SUB-LEAF`, initial depths `1 -> 2 -> 3`) under a depth-5 group (`P5`) succeeded (`200`) and atomically updated stored depths to **`SUB-G1 = 6`, `SUB-G2 = 7`, `SUB-LEAF = 8`**.
  - Reparenting the same subtree under a depth-6 group (`P6`, which would push `SUB-LEAF` to depth `9 > 8`) was rejected (`422`).
- **Multi-Connection Deactivation vs Control/Posting Mapping Write-Skew Eliminated (`DB-01`):** `validate_account_hierarchy`, `validate_control_account_mapping`, and `validate_posting_account_mapping` all share the 64-bit `accounting_coa:{tenant}:{company}` advisory lock plus `FOR KEY SHARE` on the target account. Two concurrent connections attempting account deactivation and active control-account mapping creation were strictly serialized with **zero dangling active mappings pointing at an inactive account**.
- **Existing Invariants Preserved:** Group-only parents, parent-child classification consistency, cycle prevention (including concurrent A->B / B->A reparent race), posted-activity structural immutability, and deactivation blocking when active children or active mappings exist.

---

## 8. Template and Control-Account Coverage Matrix

Full programmatic SQL breakdown and posting-event reconciliation are documented in [`docs/accounting/phase-04-travel-template-coverage-matrix.md`](../accounting/phase-04-travel-template-coverage-matrix.md) and asserted live against PostgreSQL 17 in `phase04a-financial-integrity.integration.test.ts` Test 5:

- **Template:** `MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0` (`jurisdiction = 'MY'`, `industry = 'travel_agency'`, **`is_accountant_approved = false`**).
- **Exact Verified Seeded Counts (`APP-04` Correction):**
  - **Total Accounts:** **`89`** (`29` Asset, `19` Liability, `5` Equity, `14` Income, `22` Expense)
  - **Group Headers (`is_posting_account = false`):** **`18`**
  - **Posting Accounts (`is_posting_account = true`):** **`71`**
  - **Control-Account Candidates (`is_control_account = true`):** **`20`** — covering **20 / 20 (`100%`)** of `accounting.control_account_purpose` enum values (`1210`, `1211`, `1310`, `1220`, `1140`, `1130`, `2130`, `2210`, `2220`, `2110`, `2120`, `2230`, `2320`, `2330`, `2340`, `4540`, `7110`, `3200`, `1390`, `3900`).
  - **Contra Accounts (`is_contra = true`):** **`3`** (`1219` Allowance for Doubtful Debts, `1590` Accumulated Depreciation, `4190` Commission Clawbacks & Refunds).
- **Travel Accounting Boundary Confirmed:** Customer advances (`2220`) and B2B agent wallets (`2210`) are strictly **Liabilities**; airline deposits (`1310`) are strictly **Assets**; IATA BSP Payable (`2110`) is strictly separated from Direct Airline Payable (`2120`); zero accounts treat gross airline ticket proceeds as automatic revenue.
- **Explicit Pre-Go-Live Gaps Documented:** Tax sub-accounts (SST Output vs Corporate Tax vs WHT), Malaysian payroll statutory sub-accounts (EPF/SOCSO/EIS/PCB/HRD), conditional MFRS 16 ROU/Lease Liability accounts (pending `ACC-01`), travel operational sub-accounts (B2B security deposit liability, gateway rolling reserve, ADM recoverable/absorbed, cash over/short), and realised vs unrealised FX split (pending `ACC-10`).

---

## 9. Import and Idempotency Verification

Verified in `phase04-financial-configuration.integration.test.ts` Test 4 and `phase04a-financial-integrity.integration.test.ts` Test 4:

- **Template Application Idempotency Hardening (`APP-02`, `DB-04`):** `accounting.account_template_applications.request_hash` stores a canonical SHA-256 hash of `{ templateId, conflictStrategy }` bound to `(tenant_id, company_id, idempotency_key)`:
  - Identical retry with the same `Idempotency-Key` returns `201 { replayed: true }` without duplicating accounts.
  - Divergent retry reusing the same `Idempotency-Key` with a different `conflictStrategy` or `templateId` is rejected with **`409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`**.
- **CSV Dry-Run to Confirm Cryptographic Binding (`APP-02`):**
  - `POST /api/v1/accounting/accounts/import/dry-run` returns deterministic `validationDigest` (SHA-256 over normalized CSV payload and conflict strategy).
  - `POST /api/v1/accounting/accounts/import/confirm` accepts `expectedValidationDigest` and rejects any modified payload with **`409 IMPORT_PAYLOAD_DIGEST_MISMATCH`** before mutating any row.
  - Confirm acquires the 64-bit `accounting_coa` advisory lock upfront inside the transaction and re-validates against live DB state, ensuring two concurrent CSV confirm requests serialize cleanly with zero partial imports or duplicate-code corruption.
- **CSV Formula Injection Neutralisation:** Export escapes leading `=`, `+`, `-`, `@`, `\t`, `\r` cells (verified in Phase 04 E2E).

---

## 10. Exchange-Rate Integrity

Verified in `phase04-financial-configuration.integration.test.ts` Test 3 and `phase04a-financial-integrity.integration.test.ts` Tests 4 & 5:

- **ISO 4217 Multi-Scale Currency Support Verified:**
  - `0`-decimal (`JPY`): `10000 JPY * 0.0294567890 = 294.57 MYR` (`half_up`, scale `2`), inverse `MYR -> JPY` rounds to exact integer `0`-decimal minor unit.
  - `2`-decimal (`MYR`, `USD`, `SGD`, etc.): standard `2`-decimal rounding respecting company `monetary_rounding_mode`.
  - `3`-decimal (`KWD`): `100.000 KWD * 14.5123456789 = 1451.23 MYR`, and inverse `MYR -> KWD` rounds to exact `3`-decimal minor unit (`0.001`).
- **Audit Traceability Returned (`APP-03`):** `GET /api/v1/accounting/exchange-rates/convert` now returns both `exchangeRateId` (UUID of the authoritative `approved` rate row, or `null` for same-currency `1.0000000000`) and active `policyVersion` for immutable Phase 05 journal line recording.
- **Approval & Immutability Guards (`DB-02`):**
  - `draft` FX rates are never used for conversion; `approved` rates are immutable via DB trigger; `approved_by_user_id <> created_by_user_id` SoD is enforced at both API and DB levels.
  - New `ck_exchange_rates_approved_metadata` constraint verified live on PostgreSQL 17: direct SQL inserting an `approved` rate with `approved_by_user_id = NULL` is rejected (`23514`).

---

## 11. Policy Approval Integrity

Verified in `phase04a-financial-integrity.integration.test.ts` Test 1:

- **Draft `policyPayload` Persistence (`DB-04`):** `PATCH /configuration` persists `policyPayload` JSONB on `config.company_financial_profiles`, copies it faithfully into the immutable `config.accounting_policy_versions` snapshot upon `POST /configuration/submit`, and preserves it after approval.
- **Mandatory Accountant Reference (`APP-03`):** `POST /configuration/approve` with `professionalApprovalStatus: 'approved'` and missing/empty `professionalApprovalRef` is rejected with `400` validation error; `pending_accountant_review` succeeds cleanly without fabricating external professional approval.
- **Strict Non-Overlapping Supersession & Single Active Approved Policy (`DB-02`):**
  - Submitting a new policy version after an approved version requires strictly advancing `effectiveFrom`, and approving the new version atomically sets the prior version to `superseded` with disjoint `effectiveTo = newEffectiveFrom - 1 day`.
  - Direct SQL attempting a second simultaneous `approved` policy is rejected by trigger (`23505`).
  - Direct SQL attempting overlapping effective dates across `approved`/`superseded` versions is rejected by trigger (`23P01 POLICY_EFFECTIVE_DATE_OVERLAP`).
  - Direct SQL attempting `approved`/`superseded` with `approved_by_user_id IS NULL` is rejected by `ck_policy_approved_metadata` (`23514`).
- **Company Financial Anchor Protection (`DB-02`, `APP-03`):**
  - `PATCH /api/v1/companies/:id` attempting a `timezone` change while an approved financial profile is active is rejected with **`409 COMPANY_TIMEZONE_LOCKED_BY_FINANCIAL_PROFILE`** (backed by DB trigger `platform.protect_company_financial_anchors`).
  - Direct runtime SQL attempting to change `platform.companies.base_currency` after financial configuration exists is rejected by DB trigger **`COMPANY_BASE_CURRENCY_IMMUTABLE` (`42501`)**.

---

## 12. Financial Security and Audit Review

Verified across PostgreSQL 17 (`phase03a`, `phase04`, `phase04a` suites):

- **DB-Enforced vs Backend-Enforced Security Boundary Matrix:**
  - **Enforced Directly inside PostgreSQL (`erp_app_runtime` cannot bypass even via raw SQL):**
    - `ENABLE + FORCE ROW LEVEL SECURITY` on all `27` tenant/company-scoped tables (`13` in `platform`, `2` in `audit`, `6` in `config`, `6` in `accounting`); unscoped queries return `0` rows.
    - Fail-closed branch-to-company write denial (`platform.current_scope_level() IN ('tenant', 'company')`).
    - Zero `DELETE` grants for `erp_app_runtime` on all 31 tables; `SELECT`-only on `platform.permissions`, `platform.users`, `config.currencies`, `accounting.account_templates`, `accounting.account_template_items`; `SELECT, INSERT`-only on `audit.security_events`, `audit.financial_configuration_events`, `accounting.account_template_applications`.
    - Zero grants to `PUBLIC`, `anon`, or `authenticated` across all 12 schemas and all trigger functions.
    - Append-only audit triggers blocking `UPDATE`/`DELETE` **and statement-level `BEFORE TRUNCATE`** (`trg_financial_config_events_no_truncate` + `trg_security_events_no_truncate` — verified rejected for BOTH `erp_app_runtime` and table owner `erp_migrator`).
    - Composite `(tenant_id, company_id)` foreign keys (`ON DELETE RESTRICT`), Maker != Approver CHECK constraints, approval-metadata completeness CHECK constraints, immutability triggers, and 64-bit advisory-locked concurrency triggers.
  - **Enforced in NestJS Backend Guards & Application Services:**
    - Cryptographic JWT verification (`ES256`/`RS256` JWKS via `jose`), `ScopeResolutionGuard` (non-recursive membership resolution), `PermissionGuard` (65 granular permissions), `MfaAssuranceGuard` (`aal2` on all sensitive financial configuration mutations/approvals/reopens), external auditor read-only role enforcement, Zod contract validation, and transactional `FinancialConfigAuditWriter` recording `actor_user_id`, `actor_subject`, `action`, `previous_values`, `new_values`, `reason`, and `correlation_id` inside the same DB transaction.
- **Audit Immutability Honesty Note:** As required by repository governance, PostgreSQL triggers and restricted privileges provide strong defense-in-depth against runtime and non-superuser tampering, but no single database table provides absolute immutability against a compromised cloud database superuser (`postgres`). Production compliance with Companies Act 2016 s245 (>= 7-year retention) requires periodic WORM/immutable off-DB archival in later compliance phases.

---

## 13. Hosted Migration Preflight Results

Executed **read-only** directly against `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, `aws-1-ap-southeast-1.pooler.supabase.com:5432`, user `erp_migrator`, `.certs/prod-ca-2021.crt`) with **zero remote modifications**:

| Check                       | Live Hosted Result (`pnipvspmywinnbnwzhkf`)                                                                                            | Verdict  |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Target Project Isolation    | Confirmed strictly `pnipvspmywinnbnwzhkf` (`pkfvrkrfwrmtxeeaxzsg` untouched)                                                           | **PASS** |
| Connection & TLS            | Supavisor Session Pooler `:5432`; `ssl = true`, `TLSv1.3`, `TLS_AES_256_GCM_SHA384`, `verify-full` + Root CA                           | **PASS** |
| PostgreSQL Version          | `PostgreSQL 17.12 on aarch64-unknown-linux-gnu`                                                                                        | **PASS** |
| Existing Applied Migrations | Exactly `5` rows (`01`–`05`), all `finished_at IS NOT NULL`, **100% SHA-256 match** with local migration files                         | **PASS** |
| Logical Schemas & Ownership | All `12` schemas present and owned exclusively by `erp_migrator`                                                                       | **PASS** |
| Existing Application Tables | Exactly `15` (`14` `platform` + `1` `audit`); `0` in `config` or `accounting`                                                          | **PASS** |
| Role Attributes             | `erp_migrator` & `erp_app_runtime` both `rolsuper=false, rolcreatedb=false, rolcreaterole=false, rolbypassrls=false, rolinherit=false` | **PASS** |
| Extensions (`btree_gist`)   | `default_version = "1.7"`, `installed_version = null` (zero extensions required by `06`–`08`)                                          | **PASS** |
| Capacity Headroom           | DB size `13 MB`; active connections `16 / 60` (`44` available)                                                                         | **PASS** |

---

## 14. Backup and Recovery Readiness

- **Supabase Free Plan Limitation (Explicitly Recorded):** `travel-accounting-erp-dev` runs on the Supabase **Free** tier, which provides **no** Point-in-Time Recovery (PITR) and **no** automated production daily backups.
- **Local Tooling Finding:** The local Windows workstation has no native `pg_dump` binary on `PATH`, while Docker Desktop with `postgres:17-alpine` is operational and verified.
- **Prepared Pre-Migration Logical Backup Procedure:** Documented in [`docs/database/phase-04-hosted-migration-plan.md`](../database/phase-04-hosted-migration-plan.md) using `docker run --rm ... postgres:17-alpine pg_dump` over `TLSv1.3` (`sslmode=verify-full` with `.certs/prod-ca-2021.crt`) dumping `platform`, `audit`, `config`, `accounting`, and `public._prisma_migrations` in custom format (`--format=custom`) to an untracked local `backups/` path and validating with `pg_restore --list` immediately prior to deploying Migrations `06`–`08` once approved.
- **Forward-Only Recovery Posture:** All migrations (`01`–`08`) are strictly transactional and forward-only; `prisma migrate reset` is strictly prohibited on hosted Supabase.

---

## 15. Hosted Migration Results

**NOT EXECUTED — INTENTIONALLY STOPPED PER SECTION 14 GOVERNANCE GATE.**

- **Reason:** The Phase 04A prompt authorised hosted deployment strictly for unchanged Migrations `06` and `07` only, and explicitly mandated:
  > _"If remediation changes migration SQL, requires additional migrations, expands database privileges or changes the approved accounting architecture, stop before hosted deployment and present the revised migration plan for approval. Do not conceal migration changes within an existing approval."_
- Because remediating confirmed HIGH-severity database concurrency and integrity defects (`DB-01`–`DB-06`) required creating forward-only **Migration `08`** (`20261129040200_phase04a_financial_integrity_hardening`, SHA-256 `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4`), hosted deployment was **halted prior to any remote write**.
- `pnipvspmywinnbnwzhkf` remains safely and cleanly at **Migrations `01`–`05` (`15` tables)** with **zero remote mutations**.
- The complete revised 3-migration deployment plan (`06` + `07` + `08`) is ready for explicit user approval in [`docs/database/phase-04-hosted-migration-plan.md`](../database/phase-04-hosted-migration-plan.md).

---

## 16. Hosted Schema and Privilege Verification

- **Current Hosted State (Verified Live Read-Only):** Migrations `01`–`05` (`15` tables, `12` schemas owned by `erp_migrator`, `erp_app_runtime` restricted non-superuser/non-bypassrls) remain intact and unaltered.
- **Post-Phase-04/04A Hosted State (`31` tables, `27` FORCE-RLS tables, `8` migrations, `65` permissions, `14` currencies, `89` template items, zero `DELETE` grants, zero `anon`/`authenticated` exposure):** **Verified locally on real PostgreSQL 17 (`phase02`, `phase03a`, `phase04`, `phase04a` suites); NOT YET EXECUTED ON HOSTED SUPABASE** pending Section 14 approval of Migrations `06` + `07` + `08`.

---

## 17. Hosted Financial Smoke-Test Results

- **Hosted Phase 04/04A Financial Smoke Tests:** **NOT EXECUTED** (cannot run until Migrations `06` + `07` + `08` are approved and deployed to `pnipvspmywinnbnwzhkf`).
- **Existing Hosted Baseline:** Prior Phase 03A Stage B hosted verification (`2/2` hosted smoke + `15/15` hosted E2E scenario groups on Migrations `01`–`05`) remains unaffected.

---

## 18. Complete Local Regression Results

All Section 21 verification commands and test suites executed locally with **zero failures and zero skipped tests** (strictly separated from hosted tests):

### Quality Gates & Builds

| Command                                                             | Result   | Details                                                                                                  |
| ------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                    | **PASS** | All `9` workspace projects; lockfile passed supply-chain policies                                        |
| `pnpm prisma:validate`                                              | **PASS** | Multi-file Prisma `7.10.1` schema valid (`31` models across `platform`, `audit`, `config`, `accounting`) |
| `pnpm build`                                                        | **PASS** | `8/8` packages built cleanly                                                                             |
| `pnpm typecheck`                                                    | **PASS** | `14/14` strict TypeScript checks passed (`0` errors)                                                     |
| `pnpm typecheck:root`                                               | **PASS** | Root & test TypeScript checks passed (`0` errors)                                                        |
| `pnpm lint`                                                         | **PASS** | `0` errors, `0` warnings                                                                                 |
| `pnpm format:check`                                                 | **PASS** | Prettier clean across repository                                                                         |
| `docker build ... api.Dockerfile` (`travel-erp-api:phase04a`)       | **PASS** | `DEV_COUNT=0`, `WORKING_PRECISION=80`, `/api/v1/health/live` -> `200`, `/api/v1/health/ready` -> `503`   |
| `docker build ... worker.Dockerfile` (`travel-erp-worker:phase04a`) | **PASS** | `110` prod entries; prod fail-closed env check verified; `WORKER_MODE=smoke` -> exit `0`                 |
| Governance file size check                                          | **PASS** | `AGENTS.md` = `20,381` B (`< 24,000` B); `.agents/rules/01..04` = `2,902`–`4,633` B                      |

### Local Automated Tests (`122` Total — `122` Passed, `0` Failed, `0` Skipped)

| Test Suite                                                              | Category                                     |  Passed | Failed | Skipped |
| ----------------------------------------------------------------------- | -------------------------------------------- | ------: | -----: | ------: |
| `@erp/config` (`env.schema.test.ts`)                                    | Unit                                         |      11 |      0 |       0 |
| `@erp/contracts` (`contracts.test.ts`)                                  | Unit                                         |       7 |      0 |       0 |
| `@erp/financial-math` (`financial-math.test.ts`)                        | Unit (+1 Phase 04A 80-digit test)            |       6 |      0 |       0 |
| `@erp/database` (`database.test.ts`)                                    | Unit                                         |      13 |      0 |       0 |
| `@erp/observability` (`observability.test.ts`)                          | Unit                                         |       5 |      0 |       0 |
| `@erp/permissions` (`permissions.test.ts`)                              | Unit                                         |       6 |      0 |       0 |
| `@erp/worker` (`worker-foundation.test.ts`)                             | Unit                                         |       4 |      0 |       0 |
| `@erp/api` (`accounting-domain`, `jwt-verifier`, `api-smoke`)           | Unit                                         |      20 |      0 |       0 |
| `tests/architecture/dependency-boundaries.test.ts`                      | AST Guardrails                               |       8 |      0 |       0 |
| `tests/integration/postgres-foundation.integration.test.ts`             | Real PG 17 (Ph 01C)                          |       9 |      0 |       0 |
| `tests/integration/phase02-database-security.integration.test.ts`       | Real PG 17 (8-migration replay + `0` drift)  |       7 |      0 |       0 |
| `tests/integration/phase03-iam-security.integration.test.ts`            | Real PG 17 (Ph 03)                           |       5 |      0 |       0 |
| `tests/integration/phase03-api-e2e.integration.test.ts`                 | Real PG 17 + Fastify E2E (Ph 03)             |       6 |      0 |       0 |
| `tests/integration/phase03a-security-remediation.integration.test.ts`   | Real PG 17 + Fastify E2E (Ph 03A)            |       4 |      0 |       0 |
| `tests/integration/phase04-financial-configuration.integration.test.ts` | Real PG 17 + Fastify E2E (Ph 04)             |       6 |      0 |       0 |
| `tests/integration/phase04a-financial-integrity.integration.test.ts`    | **NEW Real PG 17 Multi-Conn & E2E (Ph 04A)** |       5 |      0 |       0 |
| **Total Local Verified**                                                |                                              | **122** |  **0** |   **0** |

> **Justified Regression Assertion Update:** In `tests/integration/phase04-financial-configuration.integration.test.ts` line 1534, the superseding policy version v2 `effectiveFrom` date was updated from `'2026-07-01'` (identical to v1) to `'2026-07-02'` to comply with the newly enforced non-overlapping effective-date invariant (`DB-02b`). All 116 pre-existing tests remain preserved and passing alongside 6 new Phase 04A tests (`+6 -> 122`).

---

## 19. Dependency Security Results

- **`pnpm audit --prod`:** **0 known vulnerabilities** (`exit 0`).
- **`pnpm audit --audit-level=high`:** **0 high / 0 critical vulnerabilities** (`exit 0`; `2` moderate dev-only advisories excluded from production `pnpm deploy --prod` Docker images).
- **Secret Scan:** `19` Phase 04A modified/created files scanned — **0 secret hits**.
- **Production Image Hygiene:** Verified `DEV_COUNT=0` (zero `vitest`, `typescript`, `eslint`) inside `travel-erp-api:phase04a`.

---

## 20. Phase 05 Integration Contract

Complete Phase 05 accounting-engine contract published in [`docs/accounting/phase-05-accounting-engine-contract.md`](../accounting/phase-05-accounting-engine-contract.md), defining:

1. **Authoritative Policy & Company Anchor Resolution:** Hard gate requiring `configuration_status = 'approved'` (and `professional_approval_status = 'approved'` with non-null ref for real companies), effective-dated `policy_version_id` recording on `journal_headers`, and atomic `first_posting_locked_at` activation on the first posted journal.
2. **Deadlock-Free 5-Step Canonical PostgreSQL Locking Order:** (1) 64-bit `accounting_calendar` advisory lock (calendar DDL only) -> (2) `accounting_periods FOR SHARE` (posting) / `FOR UPDATE` (lock/reopen/close) -> (3) parent `financial_years FOR SHARE` -> (4) referenced `accounts ORDER BY id ASC FOR KEY SHARE` -> (5) Phase 05 sequence counter `FOR UPDATE` immediately pre-commit.
3. **Fail-Closed Control & Posting Account Resolution:** Direct manual entries prohibited on `is_control_account = true` outside subledger modules; missing posting mappings strictly abort (`422 MISSING_POSTING_MAPPING`) — never auto-fallback to `suspense`.
4. **80-Digit Precision, Approved FX & Single Rounding Boundary:** Mandatory reuse of `@erp/financial-math` (`FINANCIAL_WORKING_PRECISION = 80`), recording `exchange_rate_id`, `exchange_rate`, `exchange_rate_date`, and explicit FX rounding residual allocation so `SUM(base_debit) === SUM(base_credit)` holds atomically inside PostgreSQL.
5. **Dimensions, RBAC/SoD, Idempotency & Outbox:** Composite-FK validated dimensions, `aal2` + SoD guards, SHA-256 request-fingerprinted idempotency keys, and transactional outbox commits.

---

## 21. Outstanding Accounting Decisions

All **11** company-specific Malaysian statutory decisions tracked in [`docs/accounting/phase-04-accounting-decision-register.md`](../accounting/phase-04-accounting-decision-register.md) remain **OPEN — Gate B** for **Seri Mechan Travel Sdn. Bhd.** until formally signed off by a qualified Malaysian Chartered Accountant (MIA) / tax adviser:

- `ACC-01`: Reporting Framework (`MPERS` vs `MFRS` — impacts MFRS 16 lease accounts & MFRS 9 investments)
- `ACC-02`: Statutory Financial Year-End & opening cutover date
- `ACC-03`: Functional/presentation currency confirmation (`MYR` + any foreign subsidiaries)
- `ACC-04`: Production Chart of Accounts & legacy system account mapping (approval/customisation of the unapproved 89-account illustrative starter template)
- `ACC-05`: Statutory statement grouping & Principal vs Agent (Gross vs Net commission) revenue recognition policy
- `ACC-06`: Mandatory control-account bindings (IATA BSP vs Direct Airline, Customer Advances, B2B Wallets, SST, Payroll)
- `ACC-07`: Monthly close cut-off calendar & Period 13 adjustment rules
- `ACC-08`: Document numbering formats & LHDN MyInvois alignment
- `ACC-09`: Monetary rounding mode (`half_up` vs `half_even`) & cash 5-sen policy if applicable
- `ACC-10`: Official FX rate source policy (BNM / IATA ROE / bank contract) & period-end unrealised FX revaluation rules
- `ACC-11`: Director / Finance Controller MYR approval thresholds & SoD tiers

---

## 22. Remaining Technical Risks

1. **Hosted Deployment Pending Section 14 Re-Approval:** Migrations `06`, `07`, and `08` are verified locally on real PostgreSQL 17 with zero extensions and zero drift, and hosted preflight passed on PG `17.12`, but remote deployment and hosted Phase 04 financial smoke tests have not yet executed on `pnipvspmywinnbnwzhkf`.
2. **Supabase Free Plan Backup Limitation:** `travel-accounting-erp-dev` has no PITR or automated backups; pre-migration Docker `pg_dump` snapshots are required before remote deployments (acceptable for synthetic dev only; production requires paid Pro/Team PITR + off-DB immutable backups).
3. **External FX Rate Feed Automation Deferred:** Manual dual-controlled FX entry/approval is active; automated BNM / IATA ROE adapters remain behind `ExternalFxRateProviderPort` for a later integration phase.
4. **Windows Ephemeral Port Collisions in Local Unit JWKS Tests:** On Windows, Node's `undici` `fetch()` rejects a small WHATWG bad-port blocklist (e.g., `6000`, `6665–6669`, `10080`) if randomly assigned by `listen(0)` in local unit tests (`jwt-verifier.test.ts` hit this once during regression and passed on re-run); optional future test-helper hardening can retry `listen(0)` if an ephemeral port lands on the WHATWG bad-port set.
5. **Sequence Counter Allocation & Opening Cutover Deferred by Design:** Row-locked sequence counters belong to Phase 05 and balanced opening trial balances / `.xlsx` import belong to Phase 06+.

---

## 23. Required User Actions

1. **Review & Explicitly Approve Revised Hosted Migration Set (`06` + `07` + `08`):** Review [`docs/database/phase-04-hosted-migration-plan.md`](../database/phase-04-hosted-migration-plan.md) and confirm whether to authorise executing the pre-migration Docker `pg_dump` backup, deploying forward-only Migrations `06`, `07`, and `08` to `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`), and running the hosted synthetic Phase 04 financial smoke verification (Phase 04A Stage B).
2. **Authorise Local Git Commit for Phase 04A Remediations (Optional):** Confirm whether to commit the Phase 04A hardening changes (`Migration 08`, 80-digit `@erp/financial-math`, repository/contract fixes, tests, and Phase 04A reports) on top of checkpoint `03b7453`.
3. **Engage Qualified Malaysian Chartered Accountant (Parallel Gate B Track):** Resolve `ACC-01`–`ACC-11` before entering any real **Seri Mechan Travel Sdn. Bhd.** accounting policies or production chart of accounts.

---

## 24. Final Readiness Verdict

| Assessment Dimension                           | Separate Formal Verdict                                                                  | Rationale                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Local financial configuration**           | **PASS — READY**                                                                         | All Phase 04 financial master-data APIs, schemas, RLS, RBAC, MFA `aal2`, SoD, calendar, FX, COA, templates, CSV import/export, control/posting mappings, numbering, dimensions, and audit trails verified across `122/122` passing local tests (`0` failed, `0` skipped) and both Docker production builds.                                         |
| **2. Financial integrity**                     | **PASS — VERIFIED AFTER PHASE 04A REMEDIATION**                                          | All `10` confirmed audit defects (`DB-01`–`DB-06`, `APP-01`–`APP-04`) resolved and proven via 80-digit precision tests, real PostgreSQL 17 multi-connection write-skew serialization tests, descendant depth cascade tests, idempotency/digest mismatch tests, policy/FX metadata constraints, company anchor locks, and audit `TRUNCATE` triggers. |
| **3. Hosted Supabase migration**               | **HOLD PER SECTION 14 — PREFLIGHT PASSED; AWAITING APPROVAL OF MIGRATIONS 06 + 07 + 08** | Live read-only preflight passed on `pnipvspmywinnbnwzhkf` (PG `17.12`, TLSv1.3 `verify-full`, 5/5 checksums, `btree_gist = null`), and Docker `pg_dump` backup is prepared. Execution intentionally stopped before any remote write so the revised 3-migration set (including new forward-only Migration `08`) receives explicit user approval.     |
| **4. Hosted financial configuration**          | **NOT YET DEPLOYED / NOT EXECUTED**                                                      | Blocked strictly on Section 14 approval and execution of Migrations `06`–`08` on `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`); hosted synthetic financial smoke tests will execute immediately after approved deployment.                                                                                                                   |
| **5. Phase 05 technical readiness**            | **READY LOCALLY; HOSTED DEV PENDING MIGRATIONS 06–08**                                   | Local financial data model, 80-digit `@erp/financial-math`, canonical 5-step deadlock-free locking contract ([`phase-05-accounting-engine-contract.md`](../accounting/phase-05-accounting-engine-contract.md)), and multi-connection DB invariants are verified ready for Phase 05 engineering; hosted dev alignment awaits Migrations `06`–`08`.   |
| **6. Actual company accounting configuration** | **NOT CONFIGURED BY DESIGN**                                                             | Zero real **Seri Mechan Travel Sdn. Bhd.** financial policies, production COA, opening balances, or statutory rates have been entered or hardcoded; all tests use synthetic development companies only.                                                                                                                                             |
| **7. Professional accounting approval**        | **PENDING QUALIFIED MALAYSIAN CHARTERED ACCOUNTANT SIGN-OFF**                            | All 11 Gate B decisions (`ACC-01`–`ACC-11`) remain open; `MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0` remains strictly `is_accountant_approved = false`; system blocks fabricating accountant approval without a verified reference.                                                                                                                    |
