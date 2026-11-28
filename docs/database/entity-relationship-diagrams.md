# Enterprise Database Entity Relationship & Architecture Diagrams

> **Strict Implementation Honesty Legend:**
>
> - **[IMPLEMENTED — PHASE 02]:** Physically created via Prisma Migrate and verified against PostgreSQL 17 (`platform.tenants`, `platform.companies`, `platform.branches`, 12 logical schemas, 3-role privileges, fail-closed RLS helpers & policies).
> - **[CONCEPTUAL — FUTURE PHASES 03–13]:** Architectural blueprint diagrams only — NOT physically created in Phase 02.

---

## 1. Complete Database Ecosystem [IMPLEMENTED INFRASTRUCTURE + CONCEPTUAL DOMAINS]

```mermaid
flowchart TD
  Client["Web / Mobile / Partner Callers (Untrusted)"] --> Edge["Cloudflare Edge + TLS"]
  Edge --> API["NestJS 12 + Fastify 5 API (Authoritative Entry Point)"]
  API --> Outbox["integration.outbox_events (Phase 05+)"]
  Outbox --> Worker["NestJS Worker + BullMQ + Redis (Async & CPU Jobs)"]
  API --> Auth["Supabase Auth JWKS (ES256/RS256)"]
  API --> Storage["Supabase Private Storage (Signed URLs + SHA-256)"]
  API --> Pooler["Supavisor Transaction Pooler :6543 (erp_app_runtime / NOBYPASSRLS)"]
  Worker --> Pooler
  Migrate["Prisma 7 Migrate CLI (erp_migrator / Direct or Session :5432)"] --> PG["Single Physical Supabase PostgreSQL 17 Database"]
  Pooler --> PG

  subgraph PG["Single Physical PostgreSQL 17 Database (12 Logical Schemas — Zero PostgREST Exposure)"]
    S1["platform (Phase 02 Implemented: tenants, companies, branches)"]
    S2["config (Reserved Ph 04)"]
    S3["accounting (Reserved Ph 04-06)"]
    S4["travel (Reserved Ph 08)"]
    S5["airlines (Reserved Ph 09)"]
    S6["finance (Reserved Ph 10)"]
    S7["business (Reserved Ph 11)"]
    S8["assets (Reserved Ph 11)"]
    S9["compliance (Reserved Ph 12)"]
    S10["audit (Reserved Ph 03/12)"]
    S11["integration (Reserved Ph 05/08+)"]
    S12["reporting (Reserved Ph 06/13)"]
  end
```

---

## 2. Twelve-Schema Dependency Map [IMPLEMENTED SCHEMAS + ACYCLIC DAG]

```mermaid
flowchart LR
  platform["platform (Root Ownership)"]
  config["config (Years/Periods/FX/Rules)"]
  accounting["accounting (Central Double-Entry Engine)"]
  travel["travel (Customers/Bookings/Tickets)"]
  airlines["airlines (IATA BSP/Direct/ADM/ACM)"]
  finance["finance (AR/AP/Banking/Recon)"]
  business["business (Proc/Exp/Payroll/Stock)"]
  assets["assets (Fixed Assets/Leases/Loans)"]
  compliance["compliance (MyInvois/SST/Tax)"]
  audit["audit (Append-Only Audit/Close)"]
  integration["integration (Outbox/Inbox/DLQ)"]
  reporting["reporting (Read-Only Reports/BI/Consolidation)"]

  config --> platform
  accounting --> platform
  accounting --> config
  travel --> platform
  travel --> config
  travel --> accounting
  travel --> airlines
  airlines --> platform
  airlines --> config
  airlines --> accounting
  finance --> platform
  finance --> config
  finance --> accounting
  finance --> travel
  finance --> airlines
  business --> platform
  business --> config
  business --> accounting
  business --> finance
  assets --> platform
  assets --> config
  assets --> accounting
  assets --> finance
  compliance --> platform
  compliance --> accounting
  compliance --> travel
  compliance --> finance
  audit --> platform
  integration --> platform
  reporting -. "Read-Only Projections" .-> accounting
  reporting -. "Read-Only Projections" .-> travel
  reporting -. "Read-Only Projections" .-> airlines
  reporting -. "Read-Only Projections" .-> finance
  reporting -. "Read-Only Projections" .-> business
  reporting -. "Read-Only Projections" .-> assets
  reporting -. "Read-Only Projections" .-> compliance
```

---

## 3. Tenant, Company & Branch Ownership Hierarchy [IMPLEMENTED — PHASE 02]

```mermaid
erDiagram
  PLATFORM_TENANTS ||--o{ PLATFORM_COMPANIES : "owns (fk_companies_tenant RESTRICT)"
  PLATFORM_TENANTS ||--o{ PLATFORM_BRANCHES : "scopes (fk_branches_tenant RESTRICT)"
  PLATFORM_COMPANIES ||--o{ PLATFORM_BRANCHES : "owns via composite (tenant_id, company_id)"

  PLATFORM_TENANTS {
    uuid id PK "UUIDv7"
    varchar code UK "uq_tenants_code"
    varchar name
    tenant_status status
  }

  PLATFORM_COMPANIES {
    uuid id PK "UUIDv7"
    uuid tenant_id FK "uq_companies_tenant_id_id"
    varchar code UK "uq_companies_tenant_code"
    varchar legal_name
    char base_currency "ISO-4217"
    company_status status
  }

  PLATFORM_BRANCHES {
    uuid id PK "UUIDv7"
    uuid tenant_id FK "Composite FK -> companies(tenant_id, id)"
    uuid company_id FK "uq_branches_tenant_company_id"
    varchar code UK "uq_branches_tenant_company_code"
    varchar name
    branch_status status
  }
```

---

## 4. Initial Implemented Platform Models (Exact Phase 02 Physical Schema) [IMPLEMENTED — PHASE 02]

```mermaid
erDiagram
  TENANTS ||--o{ COMPANIES : "1:N tenant_id RESTRICT"
  COMPANIES ||--o{ BRANCHES : "1:N (tenant_id, company_id) RESTRICT"

  TENANTS {
    uuid id PK "default uuid(7)"
    varchar_64 code UK "ck_tenants_code_format"
    varchar_200 name "ck_tenants_name_nonempty"
    tenant_status status "active|suspended|inactive"
    varchar_64 default_timezone "Asia/Kuala_Lumpur"
    timestamptz created_at "UTC"
    timestamptz updated_at "UTC"
    int version "CHECK >= 1"
  }

  COMPANIES {
    uuid id PK "default uuid(7)"
    uuid tenant_id FK "ENABLE + FORCE RLS"
    varchar_64 code UK "unique(tenant_id, code)"
    varchar_250 legal_name "ck_companies_legal_name_nonempty"
    varchar_64 registration_number "nullable SSM ref"
    char_3 base_currency "CHECK ^[A-Z]{3}$"
    varchar_64 timezone "Asia/Kuala_Lumpur"
    company_status status "active|suspended|inactive"
    timestamptz created_at "UTC"
    timestamptz updated_at "UTC"
    int version "CHECK >= 1"
  }

  BRANCHES {
    uuid id PK "default uuid(7)"
    uuid tenant_id FK "ENABLE + FORCE RLS"
    uuid company_id FK "fk_branches_tenant_company"
    varchar_64 code UK "unique(tenant_id, company_id, code)"
    varchar_200 name "ck_branches_name_nonempty"
    branch_status status "active|inactive"
    timestamptz created_at "UTC"
    timestamptz updated_at "UTC"
    int version "CHECK >= 1"
  }
```

---

## 5. Future User, Membership, RBAC & Approvals Architecture [CONCEPTUAL — PHASE 03]

```mermaid
erDiagram
  USERS ||--o{ TENANT_MEMBERSHIPS : "belongs to"
  TENANTS ||--o{ TENANT_MEMBERSHIPS : "grants access"
  TENANT_MEMBERSHIPS ||--o{ COMPANY_MEMBERSHIPS : "scopes"
  COMPANIES ||--o{ COMPANY_MEMBERSHIPS : "isolates"
  COMPANY_MEMBERSHIPS ||--o{ BRANCH_ASSIGNMENTS : "limits"
  BRANCHES ||--o{ BRANCH_ASSIGNMENTS : "assigns"
  ROLES ||--o{ ROLE_PERMISSIONS : "contains"
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : "defines"
  COMPANY_MEMBERSHIPS ||--o{ USER_ROLE_ASSIGNMENTS : "holds"
  ROLES ||--o{ USER_ROLE_ASSIGNMENTS : "grants"
  COMPANIES ||--o{ APPROVAL_REQUESTS : "governs"
  APPROVAL_REQUESTS ||--o{ APPROVAL_DECISIONS : "logs SoD decision"

  USERS {
    uuid id PK
    uuid supabase_auth_user_id UK "JWT sub"
    varchar email
    varchar status
  }
  TENANT_MEMBERSHIPS {
    uuid id PK
    uuid tenant_id FK
    uuid user_id FK
    varchar status
  }
  COMPANY_MEMBERSHIPS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid user_id FK
  }
  BRANCH_ASSIGNMENTS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid branch_id FK
    uuid user_id FK
  }
  ROLES {
    uuid id PK
    uuid tenant_id FK
    varchar code
  }
  PERMISSIONS {
    uuid id PK
    varchar code "module:resource:action"
  }
  ROLE_PERMISSIONS {
    uuid role_id FK
    uuid permission_id FK
  }
  USER_ROLE_ASSIGNMENTS {
    uuid id PK
    uuid company_membership_id FK
    uuid role_id FK
  }
  APPROVAL_REQUESTS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid requester_user_id FK
    varchar status
  }
  APPROVAL_DECISIONS {
    uuid id PK
    uuid approval_request_id FK
    uuid approver_user_id FK "CHECK != requester"
    varchar decision
  }
```

---

## 6. Future Financial Accounting Core [CONCEPTUAL — PHASES 04–06]

```mermaid
erDiagram
  COMPANIES ||--o{ FINANCIAL_YEARS : "defines"
  FINANCIAL_YEARS ||--o{ ACCOUNTING_PERIODS : "divides into"
  COMPANIES ||--o{ CHART_OF_ACCOUNTS : "owns"
  COMPANIES ||--o{ EXCHANGE_RATES : "records"
  ACCOUNTING_PERIODS ||--o{ JOURNAL_HEADERS : "locks"
  JOURNAL_HEADERS ||--|{ JOURNAL_LINES : "must balance base Dr=Cr"
  CHART_OF_ACCOUNTS ||--o{ JOURNAL_LINES : "classifies"
  JOURNAL_HEADERS ||--o| JOURNAL_HEADERS : "linked reversal"
  CHART_OF_ACCOUNTS ||--o{ GL_PERIOD_BALANCES : "derived rebuildable summary"

  FINANCIAL_YEARS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    date start_date
    date end_date
    varchar status
  }
  ACCOUNTING_PERIODS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid financial_year_id FK
    varchar lock_status "open|soft_locked|hard_locked"
  }
  CHART_OF_ACCOUNTS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    varchar account_code UK
    boolean is_control_account
    boolean is_postable
  }
  EXCHANGE_RATES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    char from_currency
    char to_currency
    numeric_20_10 rate
    date effective_date
  }
  JOURNAL_HEADERS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid period_id FK
    varchar journal_number UK
    varchar idempotency_key UK
    date accounting_date
    varchar status "draft|posted|reversed"
  }
  JOURNAL_LINES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid journal_header_id FK
    uuid account_id FK
    numeric_20_4 base_debit_amount
    numeric_20_4 base_credit_amount
    numeric_20_10 exchange_rate
  }
  GL_PERIOD_BALANCES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid period_id FK
    uuid account_id FK
    numeric_20_4 closing_debit
    numeric_20_4 closing_credit
  }
```

---

## 7. Future Travel Sales Architecture [CONCEPTUAL — PHASE 08]

```mermaid
erDiagram
  CUSTOMERS ||--o| B2B_AGENT_PROFILES : "extends"
  CUSTOMERS ||--o| AGENT_WALLETS : "liability wallet"
  AGENT_WALLETS ||--o{ AGENT_WALLET_TRANSACTIONS : "append-only"
  CUSTOMERS ||--o{ AGENT_CREDIT_RESERVATIONS : "row-locked exposure"
  CUSTOMERS ||--o{ TRAVEL_ORDERS : "places"
  TRAVEL_ORDERS ||--|{ TRAVEL_ORDER_ITEMS : "contains"
  TRAVEL_ORDER_ITEMS ||--o{ FLIGHT_TICKETS : "issues"
  FLIGHT_TICKETS ||--o{ TICKET_COUPONS : "segments"
  FLIGHT_TICKETS ||--o{ TRAVEL_REFUND_REQUESTS : "refunds"

  CUSTOMERS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    varchar customer_type "b2b|b2c|corporate|walkin"
  }
  B2B_AGENT_PROFILES {
    uuid id PK
    uuid customer_id FK
    numeric_20_4 credit_limit
    varchar terms_mode "prepaid|credit|hybrid"
  }
  AGENT_WALLETS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid customer_id FK
    char currency
    numeric_20_4 balance_liability
  }
  AGENT_WALLET_TRANSACTIONS {
    uuid id PK
    uuid wallet_id FK
    numeric_20_4 amount
    uuid journal_header_id
  }
  AGENT_CREDIT_RESERVATIONS {
    uuid id PK
    uuid customer_id FK
    numeric_20_4 reserved_amount
    varchar status
  }
  TRAVEL_ORDERS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid customer_id FK
    varchar booking_status
    varchar payment_status
    varchar fulfilment_status
    varchar accounting_status
    numeric_20_4 gbv_amount
  }
  TRAVEL_ORDER_ITEMS {
    uuid id PK
    uuid travel_order_id FK
    varchar revenue_model "agent|principal"
    numeric_20_6 unit_price
  }
  FLIGHT_TICKETS {
    uuid id PK
    uuid travel_order_item_id FK
    varchar pnr_code
    varchar ticket_number UK
    varchar lifecycle_status
  }
  TICKET_COUPONS {
    uuid id PK
    uuid flight_ticket_id FK
    varchar route_pair
  }
  TRAVEL_REFUND_REQUESTS {
    uuid id PK
    uuid flight_ticket_id FK
    numeric_20_4 customer_refund_payable
    numeric_20_4 supplier_refund_receivable
  }
```

---

## 8. Future IATA BSP & Direct Airline Accounting [CONCEPTUAL — PHASE 09]

```mermaid
erDiagram
  AIRLINES ||--o{ AIRLINE_SETTLEMENT_ACCOUNTS : "separates BSP vs Direct"
  AIRLINE_SETTLEMENT_ACCOUNTS ||--o{ AIRLINE_DEPOSITS : "prepaid asset"
  BSP_CYCLES ||--o{ BSP_BILLING_IMPORTS : "hashes raw BSPlink"
  BSP_BILLING_IMPORTS ||--|{ BSP_BILLING_LINES : "3-way matches"
  BSP_CYCLES ||--o{ BSP_REMITTANCES : "settles"
  AIRLINES ||--o{ AIRLINE_MEMOS_ADM_ACM : "disputes"
  AIRLINES ||--o{ AIRLINE_COMMISSION_CONTRACTS : "versioned overrides"

  AIRLINES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    char_2 iata_code
    varchar numeric_code
  }
  AIRLINE_SETTLEMENT_ACCOUNTS {
    uuid id PK
    uuid airline_id FK
    varchar settlement_channel "bsp|direct_prepaid|direct_credit"
  }
  AIRLINE_DEPOSITS {
    uuid id PK
    uuid settlement_account_id FK
    numeric_20_4 asset_balance
  }
  BSP_CYCLES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    varchar cycle_code UK
    date remittance_due_date
  }
  BSP_BILLING_IMPORTS {
    uuid id PK
    uuid bsp_cycle_id FK
    char_64 raw_file_sha256 UK
  }
  BSP_BILLING_LINES {
    uuid id PK
    uuid import_id FK
    varchar ticket_number
    numeric_20_4 remittance_amount
    varchar match_status
  }
  BSP_REMITTANCES {
    uuid id PK
    uuid bsp_cycle_id FK
    numeric_20_4 total_payable
    uuid journal_header_id
  }
  AIRLINE_MEMOS_ADM_ACM {
    uuid id PK
    uuid airline_id FK
    varchar memo_type "adm|acm"
    varchar dispute_status
    numeric_20_4 amount
  }
  AIRLINE_COMMISSION_CONTRACTS {
    uuid id PK
    uuid airline_id FK
    date effective_from
    numeric_10_6 rate_fraction
  }
```

---

## 9. Future Banking, Treasury, AR & AP Architecture [CONCEPTUAL — PHASE 10]

```mermaid
erDiagram
  AR_INVOICES ||--o{ AR_ALLOCATIONS : "clears"
  AR_RECEIPTS ||--o{ AR_ALLOCATIONS : "allocates"
  SUPPLIERS ||--o{ AP_BILLS : "issues"
  AP_BILLS ||--o{ PAYMENT_VOUCHERS : "schedules"
  BANK_ACCOUNTS ||--o{ BANK_STATEMENTS : "immutable import"
  BANK_STATEMENTS ||--|{ BANK_STATEMENT_LINES : "reconciles"
  RECONCILIATION_RUNS ||--o{ RECONCILIATION_MATCHES : "1:1 / 1:N / N:1"
  CASH_REGISTERS ||--o{ CASHIER_SHIFTS : "opens/closes"

  AR_INVOICES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid customer_id FK
    date due_date
    numeric_20_4 total_amount
    numeric_20_4 open_amount
  }
  AR_RECEIPTS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    numeric_20_4 received_amount
    numeric_20_4 unallocated_amount
  }
  AR_ALLOCATIONS {
    uuid id PK
    uuid invoice_id FK
    uuid receipt_id FK
    numeric_20_4 allocated_amount
  }
  SUPPLIERS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    boolean bank_verified
  }
  AP_BILLS {
    uuid id PK
    uuid supplier_id FK
    varchar supplier_ref UK
    numeric_20_4 total_amount
  }
  PAYMENT_VOUCHERS {
    uuid id PK
    uuid company_id FK
    varchar approval_status
    numeric_20_4 payout_amount
  }
  BANK_ACCOUNTS {
    uuid id PK
    uuid company_id FK
    char_3 currency
    uuid gl_account_id
  }
  BANK_STATEMENTS {
    uuid id PK
    uuid bank_account_id FK
    char_64 file_sha256 UK
  }
  BANK_STATEMENT_LINES {
    uuid id PK
    uuid statement_id FK
    date value_date
    numeric_20_4 amount
  }
  RECONCILIATION_RUNS {
    uuid id PK
    uuid company_id FK
    varchar recon_type "bank|gateway|bsp|control"
    varchar status
  }
  RECONCILIATION_MATCHES {
    uuid id PK
    uuid recon_run_id FK
    numeric_20_4 matched_amount
  }
  CASH_REGISTERS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid branch_id FK
  }
  CASHIER_SHIFTS {
    uuid id PK
    uuid cash_register_id FK
    numeric_20_4 opening_float
    numeric_20_4 counted_closing
  }
```

---

## 10. Future Payroll, Expenses & Procurement Architecture [CONCEPTUAL — PHASE 11]

```mermaid
erDiagram
  EMPLOYEES ||--o{ EMPLOYEE_COMPENSATION_VERSIONS : "effective-dated"
  STATUTORY_RULE_VERSIONS ||--o{ PAYROLL_RUNS : "governs EPF/SOCSO/EIS/PCB"
  PAYROLL_RUNS ||--|{ PAYROLL_RUN_ITEMS : "immutable once approved"
  EMPLOYEES ||--o{ PAYROLL_RUN_ITEMS : "earns"
  PAYROLL_RUNS ||--o{ STATUTORY_REMITTANCES : "remits by agency"
  EMPLOYEES ||--o{ EMPLOYEE_CLAIMS : "submits"
  PURCHASE_ORDERS ||--o{ GOODS_RECEIPTS : "3-way matches"

  EMPLOYEES {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    varchar residency_category
    varchar status
  }
  EMPLOYEE_COMPENSATION_VERSIONS {
    uuid id PK
    uuid employee_id FK
    date effective_from
    numeric_20_4 basic_salary
  }
  STATUTORY_RULE_VERSIONS {
    uuid id PK
    varchar agency "epf|socso|eis|pcb|hrd"
    date effective_from
  }
  PAYROLL_RUNS {
    uuid id PK
    uuid company_id FK
    date payroll_month
    varchar status "draft|approved|paid"
  }
  PAYROLL_RUN_ITEMS {
    uuid id PK
    uuid payroll_run_id FK
    uuid employee_id FK
    numeric_20_4 gross_pay
    numeric_20_4 net_pay
  }
  STATUTORY_REMITTANCES {
    uuid id PK
    uuid payroll_run_id FK
    varchar agency
    varchar submission_status
    varchar payment_status
  }
  EMPLOYEE_CLAIMS {
    uuid id PK
    uuid employee_id FK
    numeric_20_4 claim_amount
    varchar approval_status
  }
  PURCHASE_ORDERS {
    uuid id PK
    uuid company_id FK
    numeric_20_4 committed_amount
  }
  GOODS_RECEIPTS {
    uuid id PK
    uuid purchase_order_id FK
    date received_date
  }
```

---

## 11. Future Assets, Leases, Inventory & Financing Architecture [CONCEPTUAL — PHASE 11]

```mermaid
erDiagram
  ASSET_CATEGORIES ||--o{ FIXED_ASSETS : "classifies"
  FIXED_ASSETS ||--o{ ASSET_DEPRECIATION_SCHEDULES : "accounting depr"
  FIXED_ASSETS ||--o{ TAX_CAPITAL_ALLOWANCE_REGISTER : "separate tax CA"
  PROPERTIES ||--o{ TENANCY_CONTRACTS : "leases"
  TENANCY_CONTRACTS ||--o{ LEASE_SCHEDULES : "operating or MFRS16 ROU"
  INVENTORY_ITEMS ||--o{ STOCK_MOVEMENTS : "perpetual qty"
  TRAVEL_ALLOTMENTS ||--o{ TRAVEL_ALLOTMENT_ALLOCATIONS : "blocks"
  LOAN_FACILITIES ||--o{ LOAN_REPAYMENT_SCHEDULES : "principal + interest"

  ASSET_CATEGORIES {
    uuid id PK
    uuid company_id FK
    varchar depr_method
  }
  FIXED_ASSETS {
    uuid id PK
    uuid company_id FK
    uuid category_id FK
    numeric_20_4 acquisition_cost
  }
  ASSET_DEPRECIATION_SCHEDULES {
    uuid id PK
    uuid fixed_asset_id FK
    numeric_20_4 depr_amount
  }
  TAX_CAPITAL_ALLOWANCE_REGISTER {
    uuid id PK
    uuid fixed_asset_id FK
    numeric_20_4 allowance_amount
  }
  PROPERTIES {
    uuid id PK
    uuid company_id FK
    varchar role "lessee|lessor"
  }
  TENANCY_CONTRACTS {
    uuid id PK
    uuid property_id FK
    varchar lease_classification
    numeric_20_4 refundable_deposit
  }
  LEASE_SCHEDULES {
    uuid id PK
    uuid tenancy_contract_id FK
    numeric_20_4 payment_amount
  }
  INVENTORY_ITEMS {
    uuid id PK
    uuid company_id FK
    numeric_18_6 on_hand_qty
  }
  STOCK_MOVEMENTS {
    uuid id PK
    uuid inventory_item_id FK
    numeric_18_6 delta_qty
    numeric_20_6 unit_cost
  }
  TRAVEL_ALLOTMENTS {
    uuid id PK
    uuid company_id FK
    date release_deadline
    numeric_20_4 prepayment_value
  }
  TRAVEL_ALLOTMENT_ALLOCATIONS {
    uuid id PK
    uuid allotment_id FK
    numeric_18_6 consumed_units
  }
  LOAN_FACILITIES {
    uuid id PK
    uuid company_id FK
    numeric_20_4 principal_balance
  }
  LOAN_REPAYMENT_SCHEDULES {
    uuid id PK
    uuid loan_facility_id FK
    numeric_20_4 principal_part
    numeric_20_4 interest_part
  }
```

---

## 12. Future Compliance, MyInvois & Audit Centre Architecture [CONCEPTUAL — PHASE 12]

```mermaid
erDiagram
  TAX_CODES ||--o{ TAX_RATE_VERSIONS : "effective-dated"
  EINVOICE_DOCUMENTS ||--o{ EINVOICE_SUBMISSIONS : "polls LHDN state"
  AUDIT_ENGAGEMENTS ||--o{ AUDIT_PBC_REQUESTS : "tracks"
  AUDIT_ENGAGEMENTS ||--o{ PROPOSED_AUDIT_ADJUSTMENTS : "draft only"
  COMPANIES ||--o{ FINANCIAL_AUDIT_EVENTS : "append-only"
  COMPANIES ||--o{ LEGAL_HOLDS : "overrides retention"

  TAX_CODES {
    uuid id PK
    uuid company_id FK
    varchar supply_type
  }
  TAX_RATE_VERSIONS {
    uuid id PK
    uuid tax_code_id FK
    date effective_from
    numeric_10_6 tax_rate
  }
  EINVOICE_DOCUMENTS {
    uuid id PK
    uuid company_id FK
    varchar issuer_role "principal|intermediary"
    boolean consolidation_blocked
    uuid journal_header_id
  }
  EINVOICE_SUBMISSIONS {
    uuid id PK
    uuid einvoice_document_id FK
    varchar lhdn_uuid
    varchar validation_status
    char_64 payload_sha256
  }
  AUDIT_ENGAGEMENTS {
    uuid id PK
    uuid company_id FK
    timestamptz access_expires_at
  }
  AUDIT_PBC_REQUESTS {
    uuid id PK
    uuid engagement_id FK
    varchar status
  }
  PROPOSED_AUDIT_ADJUSTMENTS {
    uuid id PK
    uuid engagement_id FK
    varchar management_decision
  }
  FINANCIAL_AUDIT_EVENTS {
    uuid id PK
    uuid tenant_id FK
    uuid company_id FK
    uuid actor_id
    varchar action
    timestamptz occurred_at
  }
  LEGAL_HOLDS {
    uuid id PK
    uuid company_id FK
    varchar hold_reason
    boolean is_active
  }
```

---

## 13. Database Roles & Privilege Boundaries [IMPLEMENTED — PHASE 02]

```mermaid
flowchart TD
  Admin["postgres (Bootstrap Administrator — SUPERUSER)"] -->|"One-time init-roles.sql / Supabase Role Setup"| Migrator["erp_migrator (NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS)"]
  Admin -->|"One-time init-roles.sql"| Runtime["erp_app_runtime (NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS)"]

  Migrator -->|"Owns 12 Schemas + public._prisma_migrations"| Schemas["12 ERP Schemas (platform..config)"]
  Migrator -->|"Grants Scoped USAGE + DML + Helper EXECUTE"| Runtime

  Runtime -->|"FORCE ROW LEVEL SECURITY Enforced"| PlatformTbls["platform.tenants / companies / branches"]
  Runtime -. "DENIED: DDL, ALTER, DISABLE RLS, _prisma_migrations, Reserved Schemas" .-> Blocked["Blocked by PostgreSQL Privilege Engine"]
  Unauth["anon / authenticated / PUBLIC (Supabase Data API)"] -. "ZERO Grants on All 12 Schemas" .-> Schemas
```

---

## 14. Database Migration Lifecycle [IMPLEMENTED — PHASE 02]

```mermaid
flowchart LR
  SchemaEdit["1. Edit prisma/models/*.prisma"] --> Validate["2. pnpm prisma:validate + prisma:generate"]
  Validate --> SQLMig["3. Author & Review migration.sql (DDL + CHECK + FORCE RLS + Grants)"]
  SQLMig --> LocalReplay["4. Replay on Clean Local PG 17 as non-superuser erp_migrator"]
  LocalReplay --> DriftCheck["5. prisma migrate diff --exit-code (Zero Drift)"]
  DriftCheck --> SecTests["6. pnpm test:integration (RLS, Constraints, Prisma Models)"]
  SecTests --> Review["7. Peer Review + Backup / PITR Check + Release Approval"]
  Review --> Deploy["8. Controlled pnpm prisma:migrate:deploy (DIRECT_DATABASE_URL :5432)"]
  Deploy -. "NEVER" .-> Blocked["Auto-Migrate on API Boot / db push / migrate reset / Port 6543"]
```

---

## 15. Tenant-Scoped Unified Prisma + Native SQL Transaction Lifecycle [IMPLEMENTED — PHASE 02]

```mermaid
sequenceDiagram
  autonumber
  participant API as NestJS Use Case (Verified Scope)
  participant Helper as executeUnifiedPrismaTenantTransaction
  participant Prisma as PrismaClient (@prisma/adapter-pg)
  participant PG as PostgreSQL 17 (erp_app_runtime / FORCE RLS)

  API->>Helper: validateTenantScope(tenantId, companyId?, actorId?)
  Helper->>Prisma: prisma.$transaction(async (tx) => ..., { maxWait, timeout })
  Prisma->>PG: BEGIN (Single Pooled Connection PID)
  Helper->>PG: tx.$executeRaw(Prisma.sql`SELECT set_config('app.current_tenant_id', $1, true)`)
  opt companyId provided
    Helper->>PG: tx.$executeRaw(Prisma.sql`SELECT set_config('app.current_company_id', $1, true)`)
  end
  API->>PG: Prisma Model Ops (tx.company.create / tx.branch.findMany)
  API->>PG: Parameterised Native SQL (tx.$queryRaw(Prisma.sql...) / tx.$executeRaw(Prisma.sql...))
  Note over PG: Same backend PID, same xact_id, FORCE RLS active on BOTH
  alt All Operations Succeed
    Prisma->>PG: COMMIT (SET LOCAL auto-cleared before connection returns to pool)
    Helper-->>API: Return Atomic Result
  else Any Error or Constraint Violation
    Prisma->>PG: ROLLBACK (Both Prisma & Native SQL rolled back; SET LOCAL auto-cleared)
    Helper-->>API: Propagate Error (Zero partial rows, zero context leak)
  end
```
