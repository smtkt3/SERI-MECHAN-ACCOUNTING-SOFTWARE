# Phase 05 Accounting Engine Integration Contract (Phase 04 -> Phase 05 Readiness)

> **Purpose:** Authoritative technical integration contract specifying how the future **Phase 05 Central Double-Entry Accounting Engine** (`@erp/accounting-engine` + NestJS Journal Posting Application Service) MUST consume Phase 04 financial master data, policies, precision utilities, and PostgreSQL locking protocols.
> **Scope Boundary:** Contract specification ONLY. Zero journal headers, journal lines, or authoritative GL balances are implemented in Phase 04 / 04A.

---

## Implementation alignment

The Phase 05 implementation refines the integration contract below. The company and accounting date are mandatory at the trusted backend boundary. Phase 05 rejects soft-locked, adjustment and closing-pending periods. It does not synthesise rounding residuals. An approved financial command can carry an explicit, balanced adjustment against its designated account. An unavailable historic FX rate rejects the command with an actionable financial validation error.

The implemented gateway uses the exclusive COA lock and profile update lock from the outset. The immutable posted header itself is the durable idempotency receipt. A posting approval comes from a separately issued, exact-command receipt. Phase 05 does not implement an approval-issuance workflow. The numbering counter is scoped by legal company and rendered sequence stem across policy replacements, and the full rendered number has an independent unique constraint. Yearly and monthly journal resets have visible namespace tokens. Existing preview samples remain non-consuming.

See [posting command](./phase-05-posting-command-contract.md), [locking](./phase-05-financial-invariants-and-locking.md), and [recovery](./phase-05-idempotency-and-recovery.md) for the implementation decisions.

## 1. Authoritative Financial Policy & Company Anchor Resolution

Inside the **single PostgreSQL ACID posting transaction** (`executeUnifiedPrismaTenantTransaction` scoped strictly to `{ tenantId, companyId, scopeLevel: 'company', actorId }`):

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

## 2. Calendar, Policy and COA Lock Order

Use one company-scoped PostgreSQL `READ COMMITTED` transaction. Bind the verified tenant and company before acquiring any locks. Acquire these resources in order, hold them through commit, and resolve all mutable configuration after its protecting lock has been obtained.

| Order | Resource                                        | Phase 04 writer or future posting protocol                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Calendar advisory lock                          | Use `hashtextextended('accounting_calendar:' \|\| tenant_id \|\| ':' \|\| company_id, 0)`. Phase 04 year writes, period generation and period status writes use `pg_advisory_xact_lock` before any row lock. Future posting uses `pg_advisory_xact_lock_shared`. Future year close uses the exclusive form.                                                                                                                                                                   |
| 2     | COA advisory lock                               | Use the same formula with prefix `accounting_coa`. Account, control-mapping and posting-mapping writers take the exclusive lock first. Future posting may use the shared lock when it will only read accounts and mappings. If the transaction may set first-use flags on accounts, take the exclusive COA lock up front because account writes invoke the exclusive statement trigger. Never upgrade an advisory lock from shared to exclusive within a transaction.         |
| 3     | Company, financial profile and effective policy | Lock company anchors with `FOR SHARE`, then pin the financial profile. Use `FOR UPDATE` from the outset when the request may set the first-posting flag, otherwise `FOR SHARE`. Resolve and lock the effective policy row `FOR SHARE` after the profile lock. The current approval path locks the profile before superseding or approving versions. Validate that policy selection is still correct after any wait.                                                           |
| 4     | Financial year and period                       | After the advisory gate, future posting locks the matching year, then the selected period, with `FOR SHARE`. Year close locks the year and any affected periods with `FOR UPDATE` in stable ID order. Current single-period status changes lock only the target period explicitly after the exclusive advisory gate. Period generation locks its year first and inserts new rows. PostgreSQL's period trigger checks parent ownership and bounds inside the same transaction. |
| 5     | Selected accounts, FX and dimensions            | Validate account and mapping targets under the COA lock. Pin account rows in ascending ID order using `FOR SHARE` for reads or the appropriate conflicting write lock when they will be updated. Pin the selected immutable/historical FX record and mutable dimension records as needed for their status and ownership checks. Use stable row order within each resource.                                                                                                    |
| 6     | Sequence counter                                | Acquire `FOR UPDATE` on the document counter only after validation. See Section 5 for the planned allocation protocol.                                                                                                                                                                                                                                                                                                                                                        |

Migration 09 takes exclusive company locks in statement triggers before runtime target rows are locked. This covers scoped direct SQL as well as application calls. The row triggers validate the committed state after any wait, using a fresh `READ COMMITTED` snapshot. Application paths take the same lock before reads, version checks, and explicit row locks. When a transaction genuinely needs both advisory locks, acquire calendar before COA. The locks are scoped by tenant and company, so unrelated companies operate independently.

`FOR KEY SHARE` alone permits ordinary non-key updates such as changing account status or flags. The company gates and conflicting row locks are what protect posting from subsequent configuration edits. Canonical ordering avoids the identified lock inversion. PostgreSQL can still detect deadlocks involving other commands, rows, or lock ordering outside this protocol. A definitely aborted PostgreSQL transaction (such as SQLSTATE `40P01`/`40001`) may be retried only as a new transaction after refresh and full validation, with the same idempotency identity for a financial command. A known rolled-back lock timeout may also be retried after conditions change. Resolve an uncertain commit from authoritative records and the idempotency key before any retry.

### Accounting Date & Period Rules

- Derive the default accounting date from the company's timezone and retain a distinct business date. Explicit accounting dates use canonical `YYYY-MM-DD`.
- Ordinary posting requires an open financial year and an open ordinary accounting period containing the accounting date. A year in `closing_pending` permits only the adjustments authorised by the future closing workflow.
- A `soft_locked` period requires a future adjustment workflow with independent approval and an audited reason. A `hard_locked` or `closed` period rejects posting. Evaluate these checks after acquiring the same locks used by close and reopen.
- Ordinary periods cannot overlap within their financial year. Adjustment periods use the last day of the year, and a year-boundary update that would strand an existing adjustment period is rejected.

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
   - **STRICT FAIL-CLOSED RULE:** If a mandatory posting mapping is missing or its target account is ineligible on the accounting date, **ABORT THE TRANSACTION (`422 MISSING_POSTING_MAPPING`)**. The Phase 05 accounting engine MUST **NEVER** silently substitute a `suspense` account!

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
   - Any FX rounding residual must be represented as an explicit, approved accounting effect or the command is rejected so `SUM(base_debit) === SUM(base_credit)` holds strictly inside PostgreSQL!

---

## 5. Financial Dimensions, Authorisation, Idempotency, Numbering & Atomic Audit

1. **Financial Dimensions (`config.financial_dimensions` + `platform.branches` + `platform.departments`):**
   - Validate optional `branch_id` against `platform.branches(tenant_id, company_id, id)` (`status = 'active'`), `department_id` against `platform.departments(tenant_id, company_id, id)`, and analytical dimension tags (`cost_centre`, `profit_centre`, `sales_channel`, `product_line`, `project`) against `config.financial_dimensions(tenant_id, company_id, id)` (`status = 'active'`). Cross-company dimension IDs are rejected via composite FKs + RLS.
2. **Authorisation, MFA & SoD:**
   - Reuse global guards (`JwtAuthenticationGuard` -> `ScopeResolutionGuard` -> `PermissionGuard` -> `MfaAssuranceGuard`) and `@erp/permissions` SoD contracts (`accounting.journal.create` / `approve` / `post` / `reverse`; Maker != Approver enforced on manual/adjustment journals and period overrides).
3. **Idempotency & Uncertain Commits:**
   - Enforce unique `(tenant_id, company_id, source_module, source_event_id)` and `(tenant_id, company_id, idempotency_key)` with SHA-256 request payload fingerprinting (`409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` on divergent reuse).
   - Write downstream integration events into transactional `outbox_events` inside the **same** PostgreSQL transaction. Never blindly retry `UncertainTransactionCommitError` without reconciling via idempotency key.
4. **Document Number Allocation Protocol (Phase 05):**
   - Read active policy from `config.document_numbering_policies` (`effective_from <= accounting_date`, optional branch override falling back to company-wide `branch_id IS NULL`).
   - Allocate the next integer using a row-locked upsert on the legal company and rendered sequence stem at Step 6 (immediately pre-commit), validating against `10^sequence_length - 1` (explicit `409 SEQUENCE_EXHAUSTED` guard — never silently overflowing prefix format). Rollback cleanly releases the counter increment; retries replay the already-allocated document number from the idempotency record!
5. **Phase 04 Components Phase 05 MUST Reuse Directly:**
   - `@erp/financial-math` (`parseFinancialDecimal`, `calculateChainedLineAmount`, `convertAmountWithExchangeRate`, `calculateReciprocalRate`, `roundToCurrencyMinorUnits`, `addFinancialDecimals`, `subtractFinancialDecimals`, `multiplyFinancialDecimals`, `divideFinancialDecimals`).
   - `@erp/database` (`executeUnifiedPrismaTenantTransaction`).
   - `AccountingModule` exported services (`FinancialConfigurationService`, `ChartOfAccountsService`, `ExchangeRatesService`) + `FinancialConfigAuditWriter` + `assertCompanyAccountingAccess`.
   - **Remaining Gate B Accounting Decisions (`ACC-01`–`ACC-11`):** Synthetic companies can develop and test Phase 05 end-to-end immediately; real **Seri Mechan Travel Sdn. Bhd.** financial posting MUST remain blocked by `professional_approval_status <> 'approved'` until a qualified Malaysian Chartered Accountant signs off `ACC-01`–`ACC-11`.

## 6. Phase 05 Concurrency Acceptance Tests

Run each case on separate real PostgreSQL connections with bounded waits. Exercise both orderings and inspect the final committed journal/configuration state. For each case, prove either the post secured valid inputs until commit or re-resolved configuration after waiting and rejected inputs that had become invalid.

| Concurrent operation         | Required outcome                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account deactivation         | The post holds a conflict against deactivation, or refreshes account state and rejects a deactivated target.                                                                 |
| Account eligibility change   | Changes to flags, status or effective dates cannot invalidate an in-flight account resolution.                                                                               |
| Period locking or year close | Locking/closing waits for authorised posts already holding the gate. Later posts see and enforce the new status.                                                             |
| Period reopening             | Posting uses the state committed after an authorised, audited reopening. A transaction that still sees a locked period follows the locked-period rules.                      |
| Mapping replacement          | The posting commits one consistent mapping version and account. Replacement preserves audit evidence and cannot change a version already selected for a posting.             |
| Policy replacement           | Effective-version selection and recording remain consistent with the approval transaction. Include a date at the policy-version boundary and the first-posting profile lock. |

Also test safe abort and rollback for each rejected case, including any sequence, audit and outbox effects. Verify permission and dimension ownership in the same posting boundary. These are acceptance requirements for Phase 05.
