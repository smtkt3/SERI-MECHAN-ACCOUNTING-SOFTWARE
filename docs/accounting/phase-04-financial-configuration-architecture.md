# Phase 04 — Enterprise Financial Configuration, Fiscal Calendar & Chart of Accounts Architecture

> **Repository:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Phase:** Phase 04 (Local-First Verified; Hosted Supabase Migration Deployment Pending Explicit User Approval)
> **Scope Boundary:** Financial configuration governance, policy versioning, fiscal years, accounting periods, ISO 4217 currencies, historical exchange rates, exact decimal math (`@erp/financial-math`), hierarchical Chart of Accounts, illustrative Malaysian travel agency COA template, CSV migration/export, control-account bindings, posting configuration registry, document numbering policies, analytical dimensions, and append-only financial configuration auditing.
> **Explicitly Out of Scope (Phase 05+):** Double-entry journal posting, GL account balances, opening balance journals, year-end closing entries, statutory tax/SST/MyInvois calculation engines, and frontend UI screens.

---

> **Final Phase 04A amendment:** Migration 09 supplies active mapping eligibility checks in both directions and takes company calendar/COA locks before runtime row writes. The [locking contract](./phase-05-accounting-engine-contract.md#2-calendar-policy-and-coa-lock-order) governs the current order.

## 1. Single Source of Truth & Multi-Company Financial Governance

Every legal company under a tenant (`Platform -> Tenant -> Legal Company -> Branch / Department`) owns completely isolated accounting master data:

- **`platform.companies`** remains the single authoritative source of `base_currency` (`CHAR(3)`) and `timezone`. Phase 04 never duplicates or allows a conflicting base currency inside `config.company_financial_profiles`.
- **`config.company_financial_profiles`** stores company-specific financial governance settings:
  - `accounting_framework`: `'unconfigured' | 'mpers' | 'mfrs'` (defaults to `'unconfigured'` — never invents MPERS vs MFRS).
  - `reporting_currency_code`: optional presentation currency (`CHAR(3)` FK to `config.currencies`).
  - `financial_year_end_month` / `financial_year_end_day`: nullable integers (never hardcodes December 31).
  - `monetary_rounding_mode`: `'half_up' | 'half_even'` (defaults to `'half_up'`).
  - `fx_rate_policy`: `'unconfigured' | 'spot_daily' | 'bnm_middle' | 'iata_roe' | 'monthly_average' | 'contract_custom'`.
  - `principal_vs_agent_policy`: `'unconfigured' | 'agent_net_commission' | 'principal_gross' | 'hybrid_by_product_line'` (never defaults to gross ticket sales revenue).
  - `configuration_status`: `'draft' | 'pending_approval' | 'approved' | 'superseded'`.
  - `professional_approval_status`: `'unapproved' | 'pending_accountant_review' | 'approved'`, paired with `professional_approval_ref` (e.g., MIA Chartered Accountant sign-off memo ID).
  - `first_posting_locked_at`: nullable timestamp prepared for Phase 05 to prevent silent structural policy changes once posting begins.
- **`config.accounting_policy_versions`** captures immutable effective-dated policy snapshots (`policy_version`, `effective_from`, `effective_to`, `policy_payload`, `created_by_user_id`, `approved_by_user_id`, `approved_at`).
  - Enforces Maker != Checker Segregation of Duties both in application policy (`evaluateFinancialConfigApprovalPolicy`) and via database `CHECK` constraint (`approved_by_user_id IS NULL OR approved_by_user_id <> created_by_user_id`).
  - PostgreSQL trigger `config.protect_approved_policy_version` blocks any silent mutation of an `approved` or `superseded` policy version (`SQLSTATE 42501`), permitting only controlled supersession (`approved -> superseded` with `effective_to`) when a newer version is independently approved.
- **Readiness Gate (`GET /api/v1/accounting/configuration/readiness`):** Evaluates technical completeness (`technicallyConfigured`) separately from Chartered Accountant sign-off (`professionallyApproved`) so `readyForFuturePosting` is strictly `technicallyConfigured && professionallyApproved`.

### Diagram 1 — Company Financial Profile Relationships

```mermaid
erDiagram
    PLATFORM_COMPANIES ||--o| COMPANY_FINANCIAL_PROFILES : "1:1 authoritative base_currency"
    PLATFORM_COMPANIES ||--o{ ACCOUNTING_POLICY_VERSIONS : "effective-dated snapshots"
    PLATFORM_COMPANIES ||--o{ COMPANY_CURRENCIES : "enabled currencies"
    CONFIG_CURRENCIES ||--o{ COMPANY_CURRENCIES : "ISO 4217 master"
    PLATFORM_COMPANIES ||--o{ EXCHANGE_RATES : "historical FX rates"
    PLATFORM_COMPANIES ||--o{ FINANCIAL_YEARS : "non-overlapping FYs"
    FINANCIAL_YEARS ||--o{ ACCOUNTING_PERIODS : "gapless monthly periods"
    PLATFORM_COMPANIES ||--o{ ACCOUNTS : "company-isolated COA"
    ACCOUNTS ||--o{ ACCOUNTS : "composite parent_account_id"
    ACCOUNT_TEMPLATES ||--o{ ACCOUNT_TEMPLATE_ITEMS : "versioned starter catalog"
    PLATFORM_COMPANIES ||--o{ ACCOUNT_TEMPLATE_APPLICATIONS : "idempotent apply log"
    ACCOUNTS ||--o{ CONTROL_ACCOUNT_MAPPINGS : "travel & GL controls"
    ACCOUNTS ||--o{ POSTING_ACCOUNT_MAPPINGS : "Phase 05+ event bindings"
    PLATFORM_COMPANIES ||--o{ DOCUMENT_NUMBERING_POLICIES : "format policies"
    PLATFORM_COMPANIES ||--o{ FINANCIAL_DIMENSIONS : "analytical tags"
    PLATFORM_COMPANIES ||--o{ FINANCIAL_CONFIG_EVENTS : "append-only audit trail"
```

### Diagram 2 — Financial Configuration Lifecycle

```mermaid
stateDiagram-v2
    [*] --> draft : "Initialize / Update Profile (finance_controller + MFA AAL2)"
    draft --> draft : "Iterative Draft Edits (resets approval flags)"
    draft --> pending_approval : "POST /configuration/submit (creates policy version snapshot)"
    pending_approval --> draft : "Material Edit Before Approval (re-drafts)"
    pending_approval --> approved : "POST /configuration/approve (independent approving_officer != maker + MFA AAL2)"
    approved --> superseded : "New Policy Version Independently Approved (sets effective_to)"
    superseded --> [*] : "Immutable Historical Record (DB Trigger 42501)"
```

### Diagram 3 — Financial Configuration Approval (Maker-Checker SoD & MFA AAL2)

```mermaid
sequenceDiagram
    participant Maker as "Finance Controller (MFA AAL2)"
    participant Checker as "Approving Officer (MFA AAL2)"
    participant API as "FinancialConfigurationService"
    participant PG as "PostgreSQL 17 (FORCE RLS + SoD CHECK)"

    Maker->>API: "PATCH /configuration (draft policies)"
    API->>PG: "Update profile + Append audit event"
    Maker->>API: "POST /configuration/submit"
    API->>PG: "Insert pending_approval snapshot (created_by = Maker)"
    Maker->>API: "POST /configuration/approve (attempted self-approval)"
    API-->>Maker: "403 INSUFFICIENT_PERMISSIONS / SOD_SELF_APPROVAL_PROHIBITED"
    Checker->>API: "POST /configuration/approve (policyVersionId, professionalApprovalStatus)"
    API->>PG: "Verify Checker != Maker + Supersede prior + Lock approved + Audit COMMIT"
    PG-->>API: "Immutable policy version persisted"
    API-->>Checker: "200 OK (distinguishes technical approval vs CA sign-off)"
```

---

## 2. Fiscal Calendar: Financial Years & Accounting Periods

- **Zero-Extension PostgreSQL 17.12 Compatibility:** Read-only inspection of `travel-accounting-erp-dev` (`PostgreSQL 17.12`) confirmed `btree_gist` is not pre-installed (`installed_version = null`). To guarantee 100% execution under non-superuser `erp_migrator`, Phase 04 enforces non-overlapping date ranges without any PostgreSQL extensions via transaction-scoped advisory locks (`pg_advisory_xact_lock`) inside `BEFORE INSERT OR UPDATE` triggers using built-in PostgreSQL `daterange(start_date, end_date, '[]') && ...` (`SQLSTATE 23P01`).
- **Malaysian Statutory & Leap-Year Support:** Supports standard calendar years, non-calendar Malaysian Sdn. Bhd. FYEs (e.g., 1 Jul–30 Jun, 1 Apr–31 Mar), leap years (`2024-02-29`, `2028-02-29`), mid-month incorporation start dates, and extended initial SSM transition years (up to 18–23 monthly slices) plus optional adjustment periods (`period_type = 'adjustment'`).
- **Idempotent Period Generation:** `POST /api/v1/accounting/financial-years/:id/generate-periods` acquires `SELECT ... FOR UPDATE` on the parent `accounting.financial_years` row; if periods already exist, it returns `{ generated: false, items }` with zero duplicates.
- **Controlled Period Locking & SoD Reopen:** Transitions follow `draft -> open -> soft_locked -> hard_locked`. Reopening a `soft_locked` or `hard_locked` period requires `accounting.period.reopen`, MFA `aal2`, mandatory audit reason (`>= 10` characters), and an independent active tenant `approverUserId !== actorUserId`. Direct transition to `closed` is explicitly blocked (`409 PERIOD_CLOSING_WORKFLOW_REQUIRED` / `YEAR_END_CLOSING_WORKFLOW_REQUIRED`) until Phase 06/12 full closing & reconciliation workflows exist.

### Diagram 4 — Financial Year and Period Relationships & Lifecycle

```mermaid
stateDiagram-v2
    state "Financial Year Lifecycle" as FY {
        [*] --> fy_draft : "Create Non-Overlapping FY"
        fy_draft --> fy_open : "Open FY"
        fy_open --> fy_closing_pending : "Begin Year-End Prep"
        fy_closing_pending --> fy_open : "Return to Open"
        fy_closing_pending --> fy_closed : "BLOCKED in Phase 04 (409 YEAR_END_CLOSING_WORKFLOW_REQUIRED)"
    }
    state "Accounting Period Lifecycle" as AP {
        [*] --> ap_draft : "Idempotent Monthly Generation"
        ap_draft --> ap_open : "Open Period (period.manage + MFA)"
        ap_open --> ap_soft_locked : "Soft Lock (period.lock + MFA)"
        ap_soft_locked --> ap_hard_locked : "Hard Lock (period.lock + MFA)"
        ap_soft_locked --> ap_open : "SoD Reopen (independent active approver + reason + MFA)"
        ap_hard_locked --> ap_open : "SoD Reopen (independent active approver + reason + MFA)"
        ap_hard_locked --> ap_closed : "BLOCKED in Phase 04 (409 PERIOD_CLOSING_WORKFLOW_REQUIRED)"
    }
```

---

## 3. Exact Financial Mathematics (`@erp/financial-math`), Currencies & Historical FX

- **Isolated Decimal Engine:** `packages/financial-math` creates an isolated `Decimal.clone` constructor with `FINANCIAL_WORKING_PRECISION` set to 80 so global `Decimal` configuration can never be mutated by third-party dependencies.
- **Precision Profiles Aligned with PostgreSQL `NUMERIC(p,s)`:**
  - `MONEY`: `NUMERIC(20, 4)`
  - `UNIT_PRICE`: `NUMERIC(20, 6)`
  - `EXCHANGE_RATE`: `NUMERIC(20, 10)` (strictly positive `> 0`)
  - `QUANTITY`: `NUMERIC(18, 6)`
  - `RATE_FRACTION`: `NUMERIC(10, 6)`
- **Strict Guards:** Rejects IEEE-754 floats/non-strings at runtime boundaries, rejects `-0` / scientific notation / `NaN` / `Infinity` / integer overflow / excess fractional digits, supports explicit `half_up` and `half_even` rounding at currency minor-unit boundaries (`0` for `JPY`, `2` for `MYR`/`BDT`/`USD`/`SGD`/`EUR`/`GBP`/`AED`/`SAR`/`THB`/`IDR`/`CNY`/`AUD`, `3` for `KWD`).
- **ISO 4217 Global Catalog (`config.currencies`):** Seeded with 14 active travel/regional currencies (`SELECT`-only for `erp_app_runtime`, zero runtime mutation).
- **Company Currencies & Historical FX Rates (`config.company_currencies`, `config.exchange_rates`):**
  - Base currency cannot be disabled (`409`) and must match `platform.companies.base_currency`.
  - FX rate entry validates both currencies are active for the legal company, rejects same-currency pairs (which resolve mathematically to `1.0000000000` without storing redundant rows), and requires independent Maker != Checker approval + MFA `aal2` to transition `draft -> approved` (`is_immutable = true`, enforced by PostgreSQL trigger `config.validate_and_protect_exchange_rate`).
  - Conversion preview (`GET /api/v1/accounting/exchange-rates/convert`) uses **only `approved`** rates on or before `effectiveDate`, never silently guesses missing rates (`404 EXCHANGE_RATE_NOT_FOUND`), and computes reciprocal rates (`1 / rate` to 10 decimal places) ONLY when `allowInverse=true` is explicitly requested.
  - Future external provider integration port (`ExternalFxRateProviderPort`) is defined in `apps/api/src/modules/accounting/exchange-rates/application/exchange-rate.port.ts` without connecting to any paid FX service.

### Diagram 5 — Currency and Historical Exchange Rate Relationships & Resolution

```mermaid
sequenceDiagram
    participant Caller as "API Client / Phase 05 Engine"
    participant API as "ExchangeRatesService"
    participant Math as "@erp/financial-math (Decimal.js 34d)"
    participant PG as "PostgreSQL 17 (FORCE RLS)"

    Caller->>API: "GET /exchange-rates/convert (amount, src, tgt, date, allowInverse)"
    API->>PG: "BEGIN + SET LOCAL tenant/company scope"
    API->>PG: "Load target currency minorUnitScale & company roundingMode"
    alt "src === tgt"
        API->>Math: "Apply exact rate 1.0000000000 & round to minorUnitScale"
        API-->>Caller: "200 OK (appliedRate=1.0000000000, usedInverse=false)"
    else "src !== tgt"
        API->>PG: "SELECT latest APPROVED direct rate (effective_date <= date)"
        alt "Direct approved rate found"
            API->>Math: "Multiply exact Decimal -> round at target minorUnitScale"
            API-->>Caller: "200 OK (usedInverse=false)"
        else "No direct rate & allowInverse === true"
            API->>PG: "SELECT latest APPROVED inverse rate (tgt -> src)"
            API->>Math: "Compute 1 / inverseRate (scale 10) -> convert & round"
            API-->>Caller: "200 OK (usedInverse=true)"
        else "Missing approved rate"
            API-->>Caller: "404 EXCHANGE_RATE_NOT_FOUND (no silent fallback)"
        end
    end
```

---

## 4. Hierarchical Chart of Accounts & Illustrative Travel Agency Template

- **Per-Company Uniqueness:** Account codes are unique per `(tenant_id, company_id, code)` — supporting alphanumeric formats (e.g., `1121`, `BS-1121.MYR`) so multiple legal companies under the same tenant can share identical natural account codes independently.
- **Hierarchy Integrity & Concurrent Race Protection:**
  - Composite self-FK `(tenant_id, company_id, parent_account_id) -> accounting.accounts(tenant_id, company_id, id)` guarantees cross-company/cross-tenant parent references are structurally impossible.
  - Advisory-locked PostgreSQL trigger `accounting.validate_account_hierarchy_and_lifecycle` enforces:
    1. Only non-posting group accounts (`is_posting_account = false`) may have children.
    2. Child root `classification` MUST match parent `classification`.
    3. Self-parenting and multi-node cycles (`A -> B -> C -> A`), including **concurrent reparenting races** (`A -> B` and `B -> A` in parallel transactions), are serialized and rejected (`SQLSTATE 22023` -> HTTP `422 COA_CYCLE_DETECTED`).
    4. Maximum tree depth strictly `<= 8`.
    5. Converting a group account with children into a posting account is blocked (`409`).
    6. Deactivating an account actively referenced by `control_account_mappings` or `posting_account_mappings` is blocked (`409`); hard deletion is prohibited at the DB privilege level (zero `DELETE` grant).
- **Illustrative Malaysian Travel Agency Template (`MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0`):**
  - Seeded with **89 structured accounts** (`14` groups, `75` posting accounts, `18` suggested control-account candidates, `3` explicit contra accounts: `1219` Receivables Impairment, `1590` Accumulated Depreciation, `4190` Travel Service Rebates & Discounts).
  - Explicitly flagged `is_accountant_approved = false` — requires qualified Malaysian Chartered Accountant review before production use.
  - Enforces non-negotiable travel accounting separations: **zero** automatic gross pass-through ticket sales revenue account; separates **B2B Agent Wallet Liabilities (`2210`)** and **Customer Advance Payments (`2220`)** as Liabilities; **Airline Deposits (`1310`)** as Assets; **IATA BSP Payable (`2110`)** strictly distinct from **Direct Airline Payable (`2120`)**; **Airline Commission (`4110`)** and **Ticket Service Fees (`4120`)** separated from policy-controlled **Holiday Package Revenue (`4150`)**.

### Diagram 6 — Chart of Accounts Hierarchy & Concurrent Cycle-Safe Reparenting

```mermaid
flowchart TD
    Req["PATCH /api/v1/accounting/accounts/:id (new parentAccountId)"]
    Req --> Tx["Unified Prisma + SQL Tx (SET LOCAL company scope)"]
    Tx --> Lock["DB Trigger: pg_advisory_xact_lock('accounting_coa:' || tenant || ':' || company)"]
    Lock --> Self{"parent_account_id === id?"}
    Self -- "Yes" --> ErrCycle["RAISE 22023 -> HTTP 422 COA_CYCLE_DETECTED"]
    Self -- "No" --> ParentChk{"Parent exists, is group, same classification?"}
    ParentChk -- "No" --> ErrParent["RAISE 23514 -> HTTP 422"]
    ParentChk -- "Yes" --> Walk["Walk ancestor chain (detect cycle & depth > 8)"]
    Walk -- "Cycle / Depth > 8" --> ErrCycle
    Walk -- "Valid Tree" --> Update["Update hierarchy_depth + Append Audit Event + COMMIT"]
```

### Diagram 7 — Control-Account Mappings (Travel Accounting Separation)

```mermaid
flowchart LR
    subgraph Assets["Assets (1000-1999)"]
        A1["1130 Bank Clearing"]
        A2["1140 B2C Payment Gateway Clearing"]
        A3["1210/1211 Trade & B2B Agent Receivables"]
        A4["1220 Airline Refunds Receivable"]
        A5["1310 Airline Deposits (ASSET, never expense)"]
        A6["1219/1590 Contra Assets (Credit Normal)"]
    end
    subgraph Liabilities["Liabilities (2000-2999)"]
        L1["2110 IATA BSP Payable"]
        L2["2120 Direct Airline Payable (distinct from BSP)"]
        L3["2210 B2B Agent Wallet Liabilities (never revenue)"]
        L4["2220 Customer Advance Payments (never revenue)"]
        L5["2230 Customer Refunds Payable"]
        L6["2320/2330/2340 Payroll, Statutory & Tax Payables"]
    end
    subgraph Revenue["Operating Revenue (4000-4999)"]
        R1["4110 Airline Commission Income"]
        R2["4120 Ticket Service Fee Income"]
        R3["4150 Holiday Package Revenue (Policy Controlled)"]
        R4["4540 FX Gains Control"]
    end
    A5 -. "Prepaid Funding" .-> L2
    L4 -. "Earned Only on Fulfilment" .-> R1
    L3 -. "Deducted on Issuance" .-> L1
```

---

## 5. COA Templates, Provider-Neutral CSV Migration & Future Excel/Opening-Balance Requirements

- **Template Preview & Idempotent Apply:** `POST /account-templates/:id/preview` makes zero database writes and reports any conflicting existing codes. `POST /account-templates/:id/apply` requires `Idempotency-Key` and persists an append-only receipt in `accounting.account_template_applications` unique on `(tenant_id, company_id, idempotency_key)` so retries replay cleanly with zero duplicate accounts.
- **CSV Import Specification (`POST /accounts/import/validate` & `/import/confirm`):**
  - Bounded strictly to `512 KiB` and `1,000` rows per batch (`UTF-8`, optional BOM stripped, RFC 4180 quotes).
  - **Required Columns:** `code`, `name`, `classification`, `reporting_subcategory`, `normal_balance`.
  - **Optional Columns:** `parent_code`, `is_posting_account`, `is_control_account`, `is_contra`, `status`, `currency_code`, `external_account_ref`, `description`, `reporting_group_code`.
  - **Zero Guessing Policy:** Unknown classifications or subcategories are NEVER coerced or guessed — they are explicitly rejected with row-level structured diagnostics (`UNKNOWN_CLASSIFICATION`, `UNKNOWN_SUBCATEGORY`).
  - **Topological Sort & Atomic Rollback:** Valid parent rows are automatically sorted before children even if listed out-of-order in CSV. If **any single row** fails validation or DB constraints during `/confirm`, the entire transaction rolls back cleanly (`0` partial rows).
- **Formula-Safe CSV Export (`GET /accounts/export`):** Applies OWASP spreadsheet formula-injection neutralization (prefixing values beginning with `=`, `+`, `-`, `@`, `\t`, `\r` with `'`) plus RFC 4180 quoting.
- **Future Phase 06+ Requirements (Explicitly Deferred):**
  - Native Excel (`.xlsx`) COA workbook import via isolated `apps/worker` Worker Thread parser with strict zip-bomb/macro stripping.
  - Balanced Opening Trial Balance & Historical Subledger Cutover Migration (tying `3900` Opening Balance Clearing Control to zero across AR, AP, B2B wallets, airline deposits, customer advances, and fixed assets) — belongs strictly to Phase 06 / Pre-Go-Live cutover after Chartered Accountant sign-off.

### Diagram 8 — Account Template Application (Preview & Idempotent Apply)

```mermaid
sequenceDiagram
    participant User as "Finance Controller (MFA AAL2)"
    participant API as "AccountTemplatesService"
    participant PG as "PostgreSQL 17 (Unified Tx)"

    User->>API: "POST /account-templates/:id/preview"
    API->>PG: "Read template items (89) & existing company codes (read-only)"
    API-->>User: "200 OK (isAccountantApproved=false, conflictingCodes, zero DB writes)"

    User->>API: "POST /account-templates/:id/apply + Idempotency-Key"
    API->>PG: "BEGIN + SET LOCAL company scope"
    API->>PG: "Check accounting.account_template_applications (tenant, company, idempotency_key)"
    alt "Idempotency key already applied"
        API-->>User: "201 Created (replayed=true, zero duplicate accounts)"
    else "First execution"
        API->>PG: "Insert 89 accounts in topological order + Record application receipt + Audit COMMIT"
        API-->>User: "201 Created (createdCount=89, replayed=false)"
    end
```

### Diagram 9 — Chart of Accounts Import Workflow (Dry-Run & Atomic Commit)

```mermaid
sequenceDiagram
    participant User as "Finance Controller (MFA AAL2)"
    participant API as "AccountImport / AccountTemplates Service"
    participant Val as "Pure Domain CoaCsvValidator"
    participant PG as "PostgreSQL 17 (Unified Tx)"

    User->>API: "POST /accounts/import/validate (CSV)"
    API->>PG: "Read existing company codes & active ISO currencies (read-only)"
    API->>Val: "Validate headers, classifications, cycles, depth <= 8, topological sort"
    Val-->>API: "Structured CoaCsvValidationReport (ZERO DB writes)"
    API-->>User: "200 OK (row-level errors or valid preview)"

    User->>API: "POST /accounts/import/confirm (CSV)"
    API->>PG: "BEGIN + SET LOCAL company scope"
    API->>Val: "Re-validate inside transaction snapshot"
    alt "Any validation or constraint error"
        API->>PG: "ROLLBACK (0 partial accounts persisted)"
        API-->>User: "422 VALIDATION_ERROR (structured row diagnostics)"
    else "All rows valid"
        API->>PG: "Insert accounts in topological order + Append audit event + COMMIT"
        API-->>User: "201 Created (importedCount)"
    end
```

---

## 6. Control Accounts, Posting Configuration Registry, Document Numbering & Dimensions

- **Control Accounts (`accounting.control_account_mappings`):** Binds 18 semantic financial/travel purposes (`trade_receivables`, `b2b_agent_receivables`, `trade_payables`, `agent_wallet_liabilities`, `customer_advances`, `iata_bsp_payable`, `direct_airline_payable`, `airline_deposits`, `airline_refunds_receivable`, `customer_refunds_payable`, `payment_gateway_clearing`, `bank_clearing`, `payroll_payable`, `statutory_liabilities`, `tax_payable`, `fx_gains`, `fx_losses`, `retained_earnings`, `suspense`, `opening_balance_clearing`) to verified active posting accounts in the same legal company with strict classification validation (e.g., `customer_advances` and `agent_wallet_liabilities` MUST be `liability`, `airline_deposits` MUST be `asset`, `fx_gains` MUST be `income`, `fx_losses` MUST be `expense`).
- **Posting Configuration Registry (`accounting.posting_account_mappings`):** Prepares explicit per-company mappings for 14 operational/travel posting events (`b2b_credit_ticket_sale`, `b2b_wallet_ticket_sale`, `b2c_card_payment`, `walk_in_cash_sale`, `airline_settlement`, `iata_bsp_remittance`, `agent_deposit`, `customer_refund`, `airline_refund`, `payroll`, `office_rent`, `fixed_asset_acquisition`, `depreciation`, `investment_income`). Missing mappings will fail closed in Phase 05 — the engine will **never** silently substitute a suspense account.
- **Document Numbering Policies (`config.document_numbering_policies`) & Gapless Disclaimer:**
  - Configures prefix, separator, sequence length (`4–12`), starting value, financial-year inclusion, branch-code inclusion, and reset frequency (`never | yearly | monthly`) for 10 business document types (`sales_invoice`, `purchase_bill`, `official_receipt`, `payment_voucher`, `credit_note`, `debit_note`, `journal_entry`, `refund_document`, `purchase_order`, `payroll_run`), with optimistic locking (`version`).
  - `GET /document-numbering/:id/preview` is strictly pure/read-only (`sequenceConsumed: false`) and NEVER consumes counters.
  - **PostgreSQL Concurrency & Gap-Minimisation Policy:** Standard PostgreSQL `SEQUENCE` objects (`nextval`) are non-transactional and leave gaps upon transaction rollback. Therefore, in Phase 05+, business document number allocation MUST use dedicated per-`(tenant_id, company_id, policy_id, reset_bucket)` row-locked sequence counters (`SELECT ... FOR UPDATE`) acquired **immediately prior to final commit** inside the authoritative posting transaction (minimising lock duration and rollback gaps). Even with row-locked counters, voided/cancelled posted documents remain preserved in the audit trail (never deleted or renumbered) to maintain strict Malaysian audit & LHDN MyInvois traceability.
- **Analytical Financial Dimensions (`config.financial_dimensions`):** Supports `cost_centre`, `profit_centre`, `sales_channel`, `product_line`, and `project` per legal company, deliberately reusing `platform.branches` and `platform.departments` for organisational dimensions with zero duplication.

### Diagram 10 — Future Accounting Engine Integration (Phase 04 to Phase 05 Handshake)

```mermaid
flowchart LR
    subgraph P04["Phase 04 Configuration & Master Data"]
        Prof["config.company_financial_profiles"]
        Cal["accounting.accounting_periods"]
        FX["config.exchange_rates (approved)"]
        COA["accounting.accounts"]
        Ctrl["accounting.control_account_mappings"]
        Post["accounting.posting_account_mappings"]
        Num["config.document_numbering_policies"]
        Dim["config.financial_dimensions"]
    end
    subgraph P05["Phase 05 Central Double-Entry Accounting Engine (Planned)"]
        Gate["Readiness & Period Lock Gate (FOR SHARE)"]
        Res["Posting Account & FX Resolver (fail-closed)"]
        Bal["Decimal.js Double-Entry Balancer"]
        Commit["Atomic Journal + Row-Locked Sequence + Outbox COMMIT"]
    end
    Prof --> Gate
    Cal --> Gate
    FX --> Res
    COA --> Res
    Ctrl --> Res
    Post --> Res
    Dim --> Res
    Num --> Commit
    Gate --> Res --> Bal --> Commit
```

### Diagram 11 — Document Numbering Preview (Phase 04) vs Atomic Sequence Allocation (Phase 05+)

```mermaid
sequenceDiagram
    participant Client as "Caller"
    participant P04 as "Phase 04 DocumentNumberingService"
    participant P05 as "Phase 05+ Sequence Allocator (Planned)"
    participant PG as "PostgreSQL 17"

    Note over Client,PG: "Phase 04 Non-Consuming Preview (Implemented)"
    Client->>P04: "GET /document-numbering/:id/preview?financialYearLabel=FY2027"
    P04->>PG: "SELECT policy metadata (read-only)"
    P04-->>Client: "200 OK { previewNumber: 'INV-FY2027-000001', sequenceConsumed: false }"

    Note over Client,PG: "Phase 05+ Transactional Allocation (Planned)"
    Client->>P05: "Post balanced journal / invoice"
    P05->>PG: "BEGIN -> Validate balances & period lock -> SELECT counter FOR UPDATE"
    P05->>PG: "Increment counter -> Write immutable document -> COMMIT"
    P05-->>Client: "Allocated number persisted atomically (rolled back cleanly if tx aborts)"
```

---

## 7. Security, Reconciled Permissions, RLS Matrix & Complete Phase 04 API Surface

- **Reconciled Permission Registry (`@erp/permissions` + Migration 06):** **65 total permissions** (`49` implemented, `16` reserved for Phase 05+). Promoted `accounting.coa.manage`, `accounting.period.lock`, and `accounting.period.reopen`; added 21 granular company-scoped accounting permissions (`accounting.configuration.read/manage/approve`, `accounting.financial_year.read/manage`, `accounting.period.read/manage`, `accounting.account.read/create/update/deactivate/import/export`, `accounting.control_account.manage`, `accounting.posting_config.manage`, `accounting.currency.read/manage`, `accounting.exchange_rate.manage/approve`, `accounting.document_numbering.manage`, `accounting.dimension.manage`).
- **Role SoD Separation:** `finance_controller` drafts/manages config & FX (zero `.approve` permissions); `approving_officer` holds `accounting.configuration.approve` and `accounting.exchange_rate.approve` (zero `.manage` permissions); `tenant_admin` & `company_admin` hold read-only visibility; `external_auditor` strictly holds `.read` permissions only.
- **Fail-Closed 16-Table RLS & Privilege Matrix:**
  - **13 Company-Scoped Tables** (`config.company_financial_profiles`, `config.accounting_policy_versions`, `config.company_currencies`, `config.exchange_rates`, `config.document_numbering_policies`, `config.financial_dimensions`, `accounting.financial_years`, `accounting.accounting_periods`, `accounting.accounts`, `accounting.account_template_applications`, `accounting.control_account_mappings`, `accounting.posting_account_mappings`, `audit.financial_configuration_events`): `ENABLE + FORCE ROW LEVEL SECURITY`; `SELECT` enforces `tenant_id = current_tenant_id()` and `matches_optional_company_scope(company_id)`; writes strictly require `current_scope_level() IN ('tenant', 'company')` so branch-scoped actors fail closed at the PostgreSQL layer as well as in NestJS guards.
  - **3 Global Read-Only Reference Tables** (`config.currencies`, `accounting.account_templates`, `accounting.account_template_items`): `SELECT` only for `erp_app_runtime`.
  - **Zero `DELETE` Privileges:** `erp_app_runtime` holds **zero `DELETE`** privileges on all 16 Phase 04 tables. `audit.financial_configuration_events` and `accounting.account_template_applications` hold `SELECT, INSERT` only (append-only + trigger protection).

### Diagram 12 — Phase 04 End-to-End Request Security, Scope, RLS & Atomic Audit Flow

```mermaid
sequenceDiagram
    participant Client as "Authenticated Client"
    participant G1 as "JwtAuthenticationGuard (ES256/RS256 JWKS)"
    participant G2 as "ScopeResolutionGuard (resolve_user_memberships)"
    participant G3 as "PermissionGuard + MfaAssuranceGuard (aal2)"
    participant Svc as "Accounting Vertical-Slice Service"
    participant PG as "PostgreSQL 17 (erp_app_runtime + FORCE RLS)"

    Client->>G1: "HTTP /api/v1/accounting/... + Bearer JWT + x-tenant-id + x-company-id"
    G1->>G2: "Verified externalSubject + mfaLevel"
    G2->>PG: "SECURITY DEFINER resolve_user_memberships (non-recursive)"
    G2->>G3: "Verified scopeLevel + effectivePermissions"
    G3->>Svc: "Authorized (denies branch escalation & AAL1 on sensitive routes)"
    Svc->>Svc: "assertCompanyAccountingAccess (requires explicit companyId)"
    Svc->>PG: "executeUnifiedPrismaTenantTransaction (SET LOCAL tenant/company/scope/actor)"
    PG->>PG: "Enforce FORCE RLS + Advisory-Locked Triggers + Append audit.financial_configuration_events"
    PG-->>Svc: "Atomic COMMIT (pooled connection resets SET LOCAL automatically)"
    Svc-->>Client: "Validated DTO Response (RFC 9457 Problem Details on error)"
```

### Complete Phase 04 REST API Surface (35 Secured Endpoints)

| Domain Slice           | Method & Route (`/api/v1/...`)                          | Required Permission                              | Min Scope / MFA                      |
| ---------------------- | ------------------------------------------------------- | ------------------------------------------------ | ------------------------------------ |
| **Financial Config**   | `GET /accounting/configuration`                         | `accounting.configuration.read`                  | company (branch read ok)             |
|                        | `PATCH /accounting/configuration`                       | `accounting.configuration.manage`                | `company` + MFA `aal2`               |
|                        | `POST /accounting/configuration/submit`                 | `accounting.configuration.manage`                | `company` + MFA `aal2`               |
|                        | `POST /accounting/configuration/approve`                | `accounting.configuration.approve`               | `company` + MFA `aal2` + SoD         |
|                        | `GET /accounting/configuration/readiness`               | `accounting.configuration.read`                  | company (branch read ok)             |
|                        | `GET /accounting/configuration/audit-events`            | `accounting.configuration.read`                  | company (branch read ok)             |
| **Fiscal Calendar**    | `GET /accounting/financial-years`                       | `accounting.financial_year.read`                 | company (branch read ok)             |
|                        | `POST /accounting/financial-years`                      | `accounting.financial_year.manage`               | `company` + MFA `aal2`               |
|                        | `PATCH /accounting/financial-years/:id/status`          | `accounting.financial_year.manage`               | `company` + MFA `aal2`               |
|                        | `GET /accounting/financial-years/:id/periods`           | `accounting.period.read`                         | company (branch read ok)             |
|                        | `POST /accounting/financial-years/:id/generate-periods` | `accounting.period.manage`                       | `company` + MFA `aal2`               |
|                        | `PATCH /accounting/periods/:id/status`                  | `accounting.period.manage` (+ `.lock`/`.reopen`) | `company` + MFA `aal2` + SoD reopen  |
| **Currencies & FX**    | `GET /accounting/currencies/catalog`                    | `accounting.currency.read`                       | authenticated                        |
|                        | `GET /accounting/currencies`                            | `accounting.currency.read`                       | company (branch read ok)             |
|                        | `PUT /accounting/currencies`                            | `accounting.currency.manage`                     | `company` + MFA `aal2`               |
|                        | `GET /accounting/exchange-rates`                        | `accounting.currency.read`                       | company (branch read ok)             |
|                        | `GET /accounting/exchange-rates/convert`                | `accounting.currency.read`                       | company (branch read ok)             |
|                        | `POST /accounting/exchange-rates`                       | `accounting.exchange_rate.manage`                | `company`                            |
|                        | `POST /accounting/exchange-rates/:id/approve`           | `accounting.exchange_rate.approve`               | `company` + MFA `aal2` + SoD         |
| **Chart of Accounts**  | `GET /accounting/accounts`                              | `accounting.account.read`                        | company (branch read ok)             |
|                        | `GET /accounting/accounts/tree`                         | `accounting.account.read`                        | company (branch read ok)             |
|                        | `POST /accounting/accounts`                             | `accounting.account.create`                      | `company`                            |
|                        | `PATCH /accounting/accounts/:id`                        | `accounting.account.update`                      | `company` + MFA `aal2`               |
|                        | `POST /accounting/accounts/:id/deactivate`              | `accounting.account.deactivate`                  | `company` + MFA `aal2`               |
| **Templates & CSV**    | `GET /accounting/account-templates`                     | `accounting.account.read`                        | authenticated                        |
|                        | `POST /accounting/account-templates/:id/preview`        | `accounting.account.read`                        | company (branch read ok)             |
|                        | `POST /accounting/account-templates/:id/apply`          | `accounting.account.import`                      | `company` + MFA `aal2` + Idempotency |
|                        | `POST /accounting/accounts/import/validate`             | `accounting.account.import`                      | `company` + MFA `aal2`               |
|                        | `POST /accounting/accounts/import/confirm`              | `accounting.account.import`                      | `company` + MFA `aal2`               |
|                        | `GET /accounting/accounts/export`                       | `accounting.account.export`                      | company (branch read ok)             |
| **Controls & Posting** | `GET /accounting/control-accounts`                      | `accounting.configuration.read`                  | company (branch read ok)             |
|                        | `PATCH /accounting/control-accounts`                    | `accounting.control_account.manage`              | `company` + MFA `aal2`               |
|                        | `GET /accounting/posting-configuration`                 | `accounting.configuration.read`                  | company (branch read ok)             |
|                        | `PATCH /accounting/posting-configuration`               | `accounting.posting_config.manage`               | `company` + MFA `aal2`               |
| **Numbering & Dims**   | `GET /accounting/document-numbering`                    | `accounting.configuration.read`                  | company (branch read ok)             |
|                        | `POST /accounting/document-numbering`                   | `accounting.document_numbering.manage`           | `company` + MFA `aal2`               |
|                        | `PATCH /accounting/document-numbering/:id`              | `accounting.document_numbering.manage`           | `company` + MFA `aal2`               |
|                        | `GET /accounting/document-numbering/:id/preview`        | `accounting.configuration.read`                  | company (branch read ok)             |
|                        | `GET /accounting/dimensions`                            | `accounting.configuration.read`                  | company (branch read ok)             |
|                        | `POST /accounting/dimensions`                           | `accounting.dimension.manage`                    | `company`                            |
|                        | `PATCH /accounting/dimensions/:id`                      | `accounting.dimension.manage`                    | `company`                            |
