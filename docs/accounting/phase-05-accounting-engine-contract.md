# Phase 05 Accounting Engine Integration Contract (Phase 04 -> Phase 05 Readiness)

> **Purpose:** Authoritative technical integration contract specifying how the future **Phase 05 Central Double-Entry Accounting Engine** (`@erp/accounting-engine` + NestJS Journal Posting Application Service) MUST consume Phase 04 financial master data, policies, precision utilities, and PostgreSQL locking protocols.
> **Scope Boundary:** Contract specification ONLY. Zero journal headers, journal lines, or authoritative GL balances are implemented in Phase 04 / 04A.

---

## 1. Authoritative Financial Policy & Company Anchor Resolution

Inside the **single PostgreSQL ACID posting transaction** (`executeUnifiedPrismaTenantTransaction` scoped strictly to `{ tenantId, companyId, scopeLevel: 'company' | 'tenant', actorId }`):

1. **Company Anchor (`platform.companies`):**
   - Resolve `base_currency` (`CHAR(3)`) and `timezone` (`VARCHAR(64)`). Both are protected from silent mutation by `trg_companies_protect_financial_anchors` once financial configuration is approved or posting begins.
2. **Approved Financial Profile & Policy Version (`config.company_financial_profiles` + `config.accounting_policy_versions`):**
   - Load `config.company_financial_profiles` for `(tenant_id, company_id)`.
   - **Hard Posting Gate (Production / Real Company):**
     - `configuration_status` MUST equal `'approved'`.
     - For production/live company posting (non-synthetic mode), `professional_approval_status` MUST equal `'approved'` with non-null `professional_approval_ref`.
     - Resolve the exact effective `accounting_policy_versions` row covering `accounting_date`:
       `status IN ('approved', 'superseded') AND effective_from <= accounting_date AND (effective_to IS NULL OR accounting_date <= effective_to)`.
     - Persist `policy_version_id` (or `policy_version`) on `journal_headers` for immutable audit reproducibility!
   - **First Posting Lock Activation:** On the very first posted journal for a legal company, atomically set `config.company_financial_profiles.first_posting_locked_at = COALESCE(first_posting_locked_at, NOW())` inside the posting transaction, permanently locking structural accounting framework, FYE, base currency, and timezone transitions!

---

## 2. Accounting Date, Financial Year, Period Resolution & Canonical Locking Protocol

To guarantee **zero close-vs-post races**, **zero period-reopen races**, and **zero PostgreSQL deadlocks** across concurrent posting, period locking, period reopening, and future closing operations, Phase 05 MUST adopt the following **Canonical Lock Acquisition Order**:

| Step  | Resource Locked                                                                                         | Exact PostgreSQL Lock Statement                                                                                                                                                                                                                                                   | Mode / Scope                                                                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **Company Calendar Lock** _(ONLY for DDL/calendar mutations: FY create/shrink, period create/generate)_ | `PERFORM pg_advisory_xact_lock(hashtextextended('accounting_calendar:' \|\| tenant_id \|\| ':' \|\| company_id, 0));`                                                                                                                                                             | Exclusive per-company calendar DDL                                                                                                                                                              |
| **2** | **Target Accounting Period Row**                                                                        | `SELECT id, financial_year_id, status, start_date, end_date FROM accounting.accounting_periods WHERE tenant_id = $1 AND company_id = $2 AND period_type = $3 AND start_date <= $4 AND end_date >= $4 FOR SHARE` _(Journal Posting)_ / `FOR UPDATE` _(Period Lock, Reopen, Close)_ | **`FOR SHARE` allows unlimited concurrent journal postings in the same open period while strictly blocking any concurrent `FOR UPDATE` period lock/close until all in-flight postings commit!** |
| **3** | **Parent Financial Year Row**                                                                           | `SELECT id, status FROM accounting.financial_years WHERE tenant_id = $1 AND company_id = $2 AND id = $3 FOR SHARE` _(Posting)_ / `FOR UPDATE` _(FY Close)_                                                                                                                        | Must have `status IN ('open', 'closing_pending')` (`'open'` for ordinary journals; `'closing_pending'` only for authorised adjustment entries)                                                  |
| **4** | **Referenced COA Accounts (Sorted Ascending by `id` UUID!)**                                            | `SELECT id, status, is_posting_account, is_control_account, classification, currency_code, effective_from, effective_to FROM accounting.accounts WHERE tenant_id = $1 AND company_id = $2 AND id = ANY($3::uuid[]) ORDER BY id ASC FOR KEY SHARE`                                 | Ascending UUID order **mathematically eliminates multi-line deadlocks** while blocking concurrent deactivation (`FOR UPDATE`)!                                                                  |
| **5** | **Document Sequence Counter Row** _(Acquired LAST, immediately pre-commit!)_                            | `SELECT last_value FROM config.document_sequence_counters WHERE ... FOR UPDATE` _(Phase 05 table)_                                                                                                                                                                                | Minimises lock hold time and rollback gaps to the final milliseconds of the transaction                                                                                                         |

### Accounting Date & Period Rules

- Normalize event timestamps to the legal company's authoritative `platform.companies.timezone` when deriving default `accounting_date` (explicit `accounting_date` must always be canonical `YYYY-MM-DD`).
- Ordinary postings require an `accounting_periods` row with `period_type = 'ordinary'`, `start_date <= accounting_date <= end_date`, and `status = 'open'`.
- `soft_locked` periods reject standard operational postings and permit ONLY privileged adjustment postings bearing explicit override permission (`accounting.period.reopen` / future `accounting.journal.post_soft_locked`) + audit reason.
- `hard_locked` and `closed` periods **UNCONDITIONALLY REJECT** all postings inside PostgreSQL!

---

## 3. Active Posting-Account, Control-Account & Posting Mapping Resolution

1. **Active Posting-Account Validation (`accounting.accounts`):**
   - Every journal line `account_id` MUST belong to `(tenant_id, company_id)`, satisfy `status = 'active'`, `is_posting_account = true`, and respect `effective_from <= accounting_date <= effective_to` (when set).
   - If `account.currency_code IS NOT NULL`, transaction line currency MUST match `account.currency_code`.
   - On first posted line referencing an account where `has_posted_activity = false`, atomically update `has_posted_activity = true` (triggering permanent protection of `code`, `classification`, `normal_balance`, and `is_posting_account`!).
2. **Control-Account Enforcement (`accounting.control_account_mappings`):**
   - Resolve active control mappings by `(tenant_id, company_id, purpose, scope_qualifier, status = 'active')` joined with `accounting.accounts (status = 'active', is_posting_account = true)`.
   - Any account with `is_control_account = true` **MUST REJECT direct manual journal entries** outside approved subledger modules or explicitly authorised opening-balance migration workflows, and **MUST require** a non-null `subledger_party_type` / `subledger_party_id`.
3. **Posting-Account Mapping Resolution (`accounting.posting_account_mappings`):**
   - Resolve by `(tenant_id, company_id, event_code, mapping_role, status = 'active')` respecting `effective_from <= accounting_date`.
   - **STRICT FAIL-CLOSED RULE:** If a mandatory posting mapping is missing or its target account is inactive, **ABORT THE TRANSACTION (`422 MISSING_POSTING_MAPPING`)**. The Phase 05 accounting engine MUST **NEVER** silently substitute a `suspense` account!

---

## 4. Historical Exchange Rate, Monetary Precision & Rounding Policy

1. **Working Precision (`@erp/financial-math`):**
   - All journal line calculations MUST use `@erp/financial-math` (`FINANCIAL_WORKING_PRECISION = 80` significant digits, isolated `Decimal.clone(...)`, zero JS `number` arithmetic).
   - Never round intermediate products (`quantity * unit_price * (1 + tax_rate) * fx_rate`). Round **ONLY ONCE** at the currency minor-unit boundary using the company's approved `monetary_rounding_mode` (`half_up` or `half_even`) and ISO 4217 `config.currencies.minor_unit_scale` (`0`, `2`, `3`, or `4`).
2. **Historical FX Rate Resolution (`config.exchange_rates`):**
   - Same currency (`txn_currency === base_currency`): exact rate `1.0000000000`, `exchange_rate_id = NULL`, `exchange_rate_source = 'base_currency'`.
   - Foreign currency: resolve latest **`status = 'approved'`** rate matching `(tenant_id, company_id, source = txn_currency, target = base_currency, rate_type = configured_policy_rate_type, effective_date <= accounting_date)`.
   - Never use `draft` rates; never silently fall back to `1.0` when missing (`404 EXCHANGE_RATE_NOT_FOUND`).
   - Persist `exchange_rate_id`, exact `exchange_rate NUMERIC(20,10)`, `exchange_rate_date`, `exchange_rate_source`, `txn_debit/credit`, and `base_debit/credit` on every foreign-currency journal line.
   - Multi-line FX rounding residual (typically `±0.01` MYR) MUST be explicitly allocated to the company's approved FX rounding difference account (or rejected if exceeding configured tolerance) so `SUM(base_debit) === SUM(base_credit)` holds strictly inside PostgreSQL!

---

## 5. Financial Dimensions, Authorisation, Idempotency, Numbering & Atomic Audit

1. **Financial Dimensions (`config.financial_dimensions` + `platform.branches` + `platform.departments`):**
   - Validate optional `branch_id` against `platform.branches(tenant_id, company_id, id)` (`status = 'active'`), `department_id` against `platform.departments(tenant_id, company_id, id)`, and analytical dimension tags (`cost_centre`, `profit_centre`, `sales_channel`, `product_line`, `project`) against `config.financial_dimensions(tenant_id, company_id, id)` (`status = 'active'`). Cross-company dimension IDs are rejected via composite FKs + RLS.
2. **Authorisation, MFA & SoD:**
   - Reuse global guards (`JwtAuthenticationGuard` -> `ScopeResolutionGuard` -> `PermissionGuard` -> `MfaAssuranceGuard`) and `@erp/permissions` SoD contracts (`accounting.journal.create` / `approve` / `post` / `reverse`; Maker != Approver enforced on manual/adjustment journals and period overrides).
3. **Idempotency & Uncertain Commits:**
   - Enforce unique `(tenant_id, company_id, source_module, source_event_id)` and `(tenant_id, company_id, idempotency_key)` with SHA-256 request payload fingerprinting (`409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` on divergent reuse).
   - Write downstream integration events into transactional `outbox_events` inside the **same** PostgreSQL transaction. Never blindly retry `UncertainTransactionCommitError` without reconciling via idempotency key.
4. **Document Number Allocation Protocol (Planned for Phase 05):**
   - Read active policy from `config.document_numbering_policies` (`effective_from <= accounting_date`, optional branch override falling back to company-wide `branch_id IS NULL`).
   - Allocate next integer strictly via row-locked counter table (`SELECT ... FOR UPDATE` on `(tenant_id, company_id, policy_id, reset_bucket)`) at Step 5 (immediately pre-commit), validating against `10^sequence_length - 1` (explicit `409 SEQUENCE_EXHAUSTED` guard — never silently overflowing prefix format). Rollback cleanly releases the counter increment; retries replay the already-allocated document number from the idempotency record!
5. **Phase 04 Components Phase 05 MUST Reuse Directly:**
   - `@erp/financial-math` (`parseFinancialDecimal`, `calculateChainedLineAmount`, `convertAmountWithExchangeRate`, `calculateReciprocalRate`, `roundToCurrencyMinorUnits`, `addFinancialDecimals`, `subtractFinancialDecimals`, `multiplyFinancialDecimals`, `divideFinancialDecimals`).
   - `@erp/database` (`executeUnifiedPrismaTenantTransaction`).
   - `AccountingModule` exported services (`FinancialConfigurationService`, `ChartOfAccountsService`, `ExchangeRatesService`) + `FinancialConfigAuditWriter` + `assertCompanyAccountingAccess`.
   - **Remaining Gate B Accounting Decisions (`ACC-01`–`ACC-11`):** Synthetic companies can develop and test Phase 05 end-to-end immediately; real **Seri Mechan Travel Sdn. Bhd.** financial posting MUST remain blocked by `professional_approval_status <> 'approved'` until a qualified Malaysian Chartered Accountant signs off `ACC-01`–`ACC-11`.
