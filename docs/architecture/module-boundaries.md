# Enterprise Business Module Boundaries (31-Module Architecture)

> **Architectural Rule:** The backend is a **Modular Monolith** with pragmatic Clean Architecture / DDD layering (`domain/`, `application/`, `infrastructure/`, `presentation/`) per module under `apps/api/src/modules/`.
> **Non-Negotiable Financial Invariant:** All financial posting flows MUST route through **Module 07 (General Accounting / Central Accounting Engine)**. No operational module may directly mutate ledger tables, account balances, or closed financial periods.

---

## Cross-Module Governance Rules

1. **Data Ownership & 12 Logical PostgreSQL Schemas:** All tables reside inside one physical Supabase PostgreSQL database organised into 12 approved logical schemas (`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`). Each module owns its assigned tables and exposes read projections or commands through exported application interfaces—never raw Prisma table writes from another module.
2. **Event-Driven Decoupling:** Cross-module side effects commit an event row to the **Transactional Outbox** (`integration.outbox_events`) in the same PostgreSQL transaction as the primary state mutation.
3. **Tenant & Company Scoping:** Every module validates `tenantId`, `companyId`, and (where applicable) `branchId` from the backend-resolved security context, reinforced by PostgreSQL RLS (`SET LOCAL`).
4. **Extraction Readiness:** Any high-load module (e.g., Travel Operations ingestion, Reconciliation, Payroll, Financial Intelligence, External Integrations) can later be extracted behind its application contract and outbox/queue boundary without rewriting the core accounting engine.

### 12 Logical Schema Allocation Summary

| Logical Schema | Owning ERP Modules                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| `platform`     | 01 IAM, 02 Tenants, 03 Companies, 04 Branches, 05 Departments, 27 Documents, 29 Notifications, 30 Approvals |
| `config`       | 06 Financial Configuration, 31 System Administration (feature flags, sequences, policies)                   |
| `accounting`   | 07 General Accounting (Central Double-Entry Accounting Engine, COA, GL, journals, FX reval)                 |
| `travel`       | 08 Customer Management (B2B/B2C/wallets/credit), 09 Travel Operations (orders, tickets, refunds)            |
| `airlines`     | 10 IATA & Airline Accounting (BSP cycles/imports/remittances, direct deposits, ADM/ACM, overrides)          |
| `finance`      | 11 Accounts Receivable, 12 Accounts Payable, 13 Banking & Cash, 14 Reconciliation                           |
| `business`     | 15 Procurement, 16 Expense Management, 17 Payroll & HR, 18 Inventory & Travel Allotments                    |
| `assets`       | 19 Fixed Assets, 20 Property & Rental, 21 Investments & Financing                                           |
| `compliance`   | 22 Tax & Compliance (MyInvois, SST, corporate tax, CP204, WHT, regulatory calendar)                         |
| `audit`        | 26 Audit & Financial Closing (append-only financial/security audit trails, PBC, legal holds)                |
| `integration`  | 28 External Integrations (outbox, inbox, sync runs, dead-letter queue, provider connections)                |
| `reporting`    | 23 Budgets, 24 Financial Reporting (snapshots, consolidation layer), 25 Financial Intelligence              |

---

## Complete 31-Module Architecture Matrix

### 01. Identity and Access Management (`iam`)

- **Primary Responsibilities:** Supabase Auth JWT verification (JWKS/ES256/RS256), user profile synchronization, tenant/company/branch memberships, RBAC roles, granular permission evaluation, Segregation of Duties (SoD) enforcement, MFA enforcement policies, session revocation audit, and time-limited auditor access grants.
- **Data Ownership:** `user_profiles`, `tenant_memberships`, `company_memberships`, `branch_assignments`, `roles`, `permissions`, `role_permissions`, `user_role_assignments`, `auditor_access_grants`.
- **Module Dependencies:** Tenant Management (02), Company Management (03), Branch Management (04), System Administration (31).
- **Financial Posting Responsibilities:** None (read/authorisation guard only; supplies authenticated `actorId` and approval authority to all posting calls).
- **Security Boundaries:** Authoritative RBAC source of truth; rejects unverified JWTs and client-supplied roles; restricts privilege escalation and self-granting.
- **Future API Endpoints:** `/api/v1/auth/me`, `/api/v1/iam/roles`, `/api/v1/iam/permissions`, `/api/v1/iam/memberships`, `/api/v1/iam/auditor-grants`.
- **Integration Events:** `iam.membership.granted`, `iam.membership.revoked`, `iam.role.updated`, `iam.session.revoked`.
- **Audit Requirements:** Security audit log for every login/scope resolution failure, role/permission mutation, MFA change, and emergency access grant.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 03 (database tables in Phase 02; contracts established in Phase 01).

### 02. Tenant Management (`tenants`)

- **Primary Responsibilities:** SaaS tenant lifecycle (onboarding, suspension, plan/quota metadata, data residency/retention policy, offboarding/export governance).
- **Data Ownership:** `tenants`, `tenant_settings`, `tenant_subscription_profiles`.
- **Module Dependencies:** IAM (01), System Administration (31).
- **Financial Posting Responsibilities:** None (platform-level metadata, separate from tenant legal-entity accounting).
- **Security Boundaries:** Strictly platform-admin managed; tenant users may read own tenant metadata only.
- **Future API Endpoints:** `/api/v1/tenants`, `/api/v1/tenants/:id/settings`.
- **Integration Events:** `tenant.provisioned`, `tenant.suspended`, `tenant.settings.updated`.
- **Audit Requirements:** Full security & platform audit trail for provisioning, suspension, and retention changes.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 03 (database tables in Phase 02; commercial billing extensions in Phase 13).

### 03. Company Management (`companies`)

- **Primary Responsibilities:** Legal entity registry (SSM registration number, TIN, SST registration, IATA agency code/numeric code, base/functional currency, reporting framework MPERS/MFRS election, fiscal year configuration, company-level policies).
- **Data Ownership:** `companies`, `company_tax_profiles`, `company_accounting_policies`, `company_iata_registrations`.
- **Module Dependencies:** Tenant Management (02), IAM (01), Financial Configuration (06).
- **Financial Posting Responsibilities:** None directly; owns legal-entity boundaries and framework versions governing General Accounting (07).
- **Security Boundaries:** Legal company isolation boundary; users without explicit `company_memberships` cannot view or post to company data.
- **Future API Endpoints:** `/api/v1/companies`, `/api/v1/companies/:id/policies`, `/api/v1/companies/:id/tax-profile`.
- **Integration Events:** `company.created`, `company.policy.versioned`, `company.framework.transitioned`.
- **Audit Requirements:** Financial & security audit log for SSM/TIN/currency/framework/policy changes with controller approval.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 03 (database tables in Phase 02).

### 04. Branch Management (`branches`)

- **Primary Responsibilities:** Physical/operational branch registry per legal company, branch accounting dimension codes, cashier/till location mapping, branch-level user access scope.
- **Data Ownership:** `branches`, `branch_operating_profiles`.
- **Module Dependencies:** Company Management (03), IAM (01).
- **Financial Posting Responsibilities:** Supplies mandatory/optional `branchId` accounting dimension to General Accounting (07).
- **Security Boundaries:** Branch-scoped users restricted to authorised branches within their authorised legal company.
- **Future API Endpoints:** `/api/v1/companies/:companyId/branches`, `/api/v1/branches/:id`.
- **Integration Events:** `branch.created`, `branch.deactivated`.
- **Audit Requirements:** Audit trail on branch creation, deactivation, and code changes.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 03 (database tables in Phase 02).

### 05. Department Management (`departments`)

- **Primary Responsibilities:** Organisational cost-centre / department hierarchy per legal company for expense allocation, payroll costing, budgeting, and managerial reporting.
- **Data Ownership:** `departments`, `cost_centres`.
- **Module Dependencies:** Company Management (03), Branch Management (04).
- **Financial Posting Responsibilities:** Supplies `departmentId` / cost-centre dimension for GL lines.
- **Security Boundaries:** Scoped to legal company; write access restricted to finance controller / HR admin.
- **Future API Endpoints:** `/api/v1/departments`, `/api/v1/cost-centres`.
- **Integration Events:** `department.created`, `department.updated`.
- **Audit Requirements:** Audit trail on cost-centre hierarchy modifications.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 03 (database tables in Phase 02).

### 06. Financial Configuration (`financial-config`)

- **Primary Responsibilities:** Financial years, accounting periods (open/soft-locked/hard-locked), currencies, historical exchange rates (spot/closing/average with rate source and date), document numbering sequences (gapless/controlled prefixes per legal company), posting rule templates (effective-dated & versioned), tolerance thresholds.
- **Data Ownership:** `financial_years`, `accounting_periods`, `currencies`, `exchange_rates`, `document_sequences`, `posting_rule_versions`, `tolerance_policies`.
- **Module Dependencies:** Company Management (03), IAM (01), Approval Management (30).
- **Financial Posting Responsibilities:** Governs period eligibility, FX conversion rates, and rule versions consumed by General Accounting (07).
- **Security Boundaries:** Controller-only write access; period reopening and rule publication require approval workflow.
- **Future API Endpoints:** `/api/v1/financial-years`, `/api/v1/accounting-periods`, `/api/v1/exchange-rates`, `/api/v1/posting-rules`, `/api/v1/document-sequences`.
- **Integration Events:** `period.soft_locked`, `period.hard_locked`, `period.reopened`, `exchange_rate.published`, `posting_rule.published`.
- **Audit Requirements:** Mandatory financial audit trail with reason and approver for every period lock/reopen, FX rate override, and posting rule change.
- **PostgreSQL Schema:** `config`
- **Expected Implementation Phase:** Phase 04 (database tables in Phase 02).

### 07. General Accounting (`general-accounting` — Central Accounting Engine)

- **Primary Responsibilities:** Chart of Accounts (COA), control account rules, double-entry journal validation and atomic posting, manual/recurring/reversal/adjustment/opening journals, multi-currency base translation, FX revaluation runs, accruals/prepayments/provisions schedules, intercompany reciprocal tagging, and authoritative GL ledger queries.
- **Data Ownership:** `chart_of_accounts`, `journal_headers`, `journal_lines`, `journal_reversal_links`, `recurring_journal_templates`, `accrual_schedules`, `prepayment_schedules`, `fx_revaluation_runs`, `gl_period_balances` (derived/reconcilable summary).
- **Module Dependencies:** Company Management (03), Branch (04), Department (05), Financial Configuration (06), Approval Management (30), Audit (26).
- **Financial Posting Responsibilities:** **SOLE AUTHORITATIVE POSTING GATEWAY.** Enforces balanced debits = credits, period lock checks (with transactional locking), active/postable account checks, control-account subledger discipline, idempotency keys, immutability of posted rows, and atomic outbox writes.
- **Security Boundaries:** Direct posting to control accounts blocked except controlled migration mode; posted journals immutable; maker-checker for manual/adjustment journals.
- **Future API Endpoints:** `/api/v1/accounts`, `/api/v1/journals`, `/api/v1/journals/:id/post`, `/api/v1/journals/:id/reverse`, `/api/v1/journals/recurring`, `/api/v1/fx-revaluations`, `/api/v1/ledger/trial-balance`.
- **Integration Events:** `accounting.journal.posted`, `accounting.journal.reversed`, `accounting.fx_revaluation.posted`.
- **Audit Requirements:** Immutable accounting history + financial audit trail linking source document, posting rule version, preparer, approver, and correlation ID.
- **PostgreSQL Schema:** `accounting`
- **Expected Implementation Phase:** Phase 04 (COA), Phase 05 (Central Double-Entry Engine), Phase 06 (GL, manual/recurring journals, accruals, prepayments, FX revaluation).

### 08. Customer Management (`customers`)

- **Primary Responsibilities:** B2B travel agents (KYC, SSM, credit limits, tenor, collateral, risk rating, hybrid wallet/credit terms), B2C/OTA customers, corporate accounts, walk-in customer records, B2B prepaid wallet ledgers (atomic reservation & deduction), refundable security deposits, and customer advance tracking.
- **Data Ownership:** `customers`, `b2b_agent_profiles`, `agent_credit_limits`, `agent_credit_reservations`, `agent_wallets`, `agent_wallet_transactions`, `customer_security_deposits`.
- **Module Dependencies:** Company (03), Branch (04), General Accounting (07), Approval Management (30), Document Management (27).
- **Financial Posting Responsibilities:** Requests balanced journals via Module 07 for wallet top-ups (liability), wallet refunds, security deposits (distinct liability), wallet application to AR, and customer advances.
- **Security Boundaries:** Credit limit setup/override requires independent approver (SoD); atomic row-level DB lock prevents concurrent wallet overspend or credit limit breach.
- **Future API Endpoints:** `/api/v1/customers`, `/api/v1/agents/:id/credit-limit`, `/api/v1/agents/:id/wallet`, `/api/v1/agents/:id/deposits`.
- **Integration Events:** `customer.created`, `agent.credit_limit.approved`, `agent.wallet.credited`, `agent.wallet.reserved`, `agent.wallet.debited`.
- **Audit Requirements:** Financial audit trail on KYC verification, credit limit changes/overrides, wallet movements, and deposit releases; PDPA controls on personal customer data.
- **PostgreSQL Schema:** `travel`
- **Expected Implementation Phase:** Phase 08.

### 09. Travel Operations (`travel-operations`)

- **Primary Responsibilities:** Booking & service order register across B2B, B2C/Flyseri OTA, corporate, and walk-in channels; flight tickets (PNR vs issued ticket separation, coupons, fare/tax/fee breakdown, voids, exchanges/reissues), hotels, visas, holiday packages, transportation, fulfilment milestone tracking, customer refunds & cancellations, chargeback disputes, principal-vs-agent policy tagging, and ticket/route profitability source metrics.
- **Data Ownership:** `travel_orders`, `travel_order_items`, `flight_tickets`, `ticket_coupons`, `ticket_exchange_chains`, `travel_service_fulfilments`, `travel_refund_requests`, `travel_chargebacks`.
- **Module Dependencies:** Customer Management (08), IATA & Airline Accounting (10), General Accounting (07), Accounts Receivable (11), Tax & Compliance (22), External Integrations (28), Approval Management (30).
- **Financial Posting Responsibilities:** Triggers postings via Module 07 on verified financial milestones (customer advance on payment capture, earned agent fee vs principal revenue on fulfilment/issuance, supplier liability without double-counting BSP, linked exchange deltas, refund obligations, chargeback losses).
- **Security Boundaries:** Strict state machine separating booking, payment, issuance, fulfilment, settlement, accounting, refund, reconciliation, and e-Invoice states; sales/ticketing cannot post manual journals or approve refunds.
- **Future API Endpoints:** `/api/v1/travel/orders`, `/api/v1/travel/tickets`, `/api/v1/travel/tickets/:id/reissue`, `/api/v1/travel/tickets/:id/void`, `/api/v1/travel/refunds`, `/api/v1/travel/chargebacks`.
- **Integration Events:** `travel.order.captured`, `travel.ticket.issued`, `travel.ticket.voided`, `travel.ticket.reissued`, `travel.service.fulfilled`, `travel.refund.approved`.
- **Audit Requirements:** Complete ticket/order passport from source PNR/webhook to GL journal; passenger PII minimisation and log redaction.
- **PostgreSQL Schema:** `travel`
- **Expected Implementation Phase:** Phase 08.

### 10. IATA and Airline Accounting (`airline-finance`)

- **Primary Responsibilities:** Airline master registry, IATA BSP billing statement imports (with raw SHA-256 hash), BSPlink cycle calendars, BSP 3-way matching (GDS/OTA vs BSP vs GL), BSP remittance schedules & settlement forecasts, bank guarantees & financial security exposure tracking, direct airline deposit/prepaid/credit accounts (distinct from BSP even for same carrier), ADM/ACM lifecycle & dispute tracking, airline commissions, overrides & volume incentives.
- **Data Ownership:** `airlines`, `bsp_cycles`, `bsp_billing_imports`, `bsp_billing_lines`, `bsp_remittances`, `airline_bank_guarantees`, `airline_settlement_accounts`, `airline_deposits`, `airline_memos_adm_acm`, `airline_commission_contracts`, `airline_incentive_accruals`.
- **Module Dependencies:** Travel Operations (09), General Accounting (07), Accounts Payable (12), Banking & Cash (13), Reconciliation (14), Document Management (27), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: BSP remittance allocation, direct deposit funding (asset) & utilisation, accepted ADM expenses/provisions/recoverable agent charges, ACM credits, and earned/measurable commission & override accruals. Strictly prevents double recognition of ticket + BSP liability.
- **Security Boundaries:** Separate maker/approver for BSP remittance release and ADM write-offs; preserves original imported BSPlink files immutably.
- **Future API Endpoints:** `/api/v1/airlines`, `/api/v1/bsp/imports`, `/api/v1/bsp/cycles`, `/api/v1/bsp/remittances`, `/api/v1/airlines/memos`, `/api/v1/airlines/deposits`, `/api/v1/airlines/commissions`.
- **Integration Events:** `bsp.import.completed`, `bsp.cycle.reconciled`, `bsp.remittance.paid`, `airline.adm.received`, `airline.adm.resolved`, `airline.commission.accrued`.
- **Audit Requirements:** Immutable raw BSPlink file hash, cycle payable bridge, ADM dispute decision history, and supplier balance confirmations.
- **PostgreSQL Schema:** `airlines`
- **Expected Implementation Phase:** Phase 09.

### 11. Accounts Receivable (`accounts-receivable`)

- **Primary Responsibilities:** Sales invoices, debit/credit notes, official receipts, FIFO or explicit invoice receipt allocation, unallocated customer receipt handling, invoice due-date ageing, disputed invoice flagging, collection promises, impairment allowance schedules (MPERS/MFRS policy), and controlled bad-debt write-offs/recoveries.
- **Data Ownership:** `ar_invoices`, `ar_invoice_lines`, `ar_credit_notes`, `ar_debit_notes`, `ar_receipts`, `ar_allocations`, `ar_impairment_provisions`, `ar_collection_logs`.
- **Module Dependencies:** Customer Management (08), Travel Operations (09), General Accounting (07), Banking & Cash (13), Tax & Compliance (22), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: AR recognition, receipt clearing, unallocated receipt reclassification, credit/debit notes, impairment allowances, and approved write-offs.
- **Security Boundaries:** Over-allocation prevented by DB constraints/locks; cross-agent netting blocked without approval; write-offs require separate controller/director approval.
- **Future API Endpoints:** `/api/v1/invoices`, `/api/v1/receipts`, `/api/v1/ar/credit-notes`, `/api/v1/ar/allocations`, `/api/v1/ar/ageing`, `/api/v1/ar/impairment`.
- **Integration Events:** `ar.invoice.posted`, `ar.receipt.allocated`, `ar.credit_note.posted`, `ar.writeoff.approved`.
- **Audit Requirements:** AR control account tie-out to open-item subledger, debtor confirmations, and approval trail for credit notes and write-offs.
- **PostgreSQL Schema:** `finance`
- **Expected Implementation Phase:** Phase 10.

### 12. Accounts Payable (`accounts-payable`)

- **Primary Responsibilities:** Non-BSP & general supplier registry, supplier bank-detail verification (dual control), purchase bills, supplier credit/debit notes, supplier prepayments, payment vouchers, payment batch scheduling, partial payments, and supplier balance confirmations.
- **Data Ownership:** `suppliers`, `supplier_bank_accounts`, `ap_bills`, `ap_bill_lines`, `ap_credit_notes`, `payment_vouchers`, `payment_batches`, `ap_allocations`.
- **Module Dependencies:** General Accounting (07), Procurement (15), Expense Management (16), Airline Finance (10), Banking & Cash (13), Tax & Compliance (22), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: liability recognition (distinct from payment approval), supplier prepayment assets, credit notes, WHT liabilities, and payment settlement clearing AP.
- **Security Boundaries:** Strict SoD—AP clerk cannot approve own payment vouchers, release bank batches, or unilaterally modify supplier bank details (call-back verification required). Duplicate invoice prevention by `(companyId, supplierId, referenceNumber)`.
- **Future API Endpoints:** `/api/v1/suppliers`, `/api/v1/bills`, `/api/v1/payments/vouchers`, `/api/v1/payments/batches`, `/api/v1/ap/ageing`.
- **Integration Events:** `ap.bill.posted`, `ap.voucher.approved`, `ap.payment.settled`, `supplier.bank_details.verified`.
- **Audit Requirements:** AP control tie-out, vendor bank-change audit trail, duplicate payment alerts, and payment batch authorisation evidence.
- **PostgreSQL Schema:** `finance`
- **Expected Implementation Phase:** Phase 10.

### 13. Banking and Cash (`banking-cash`)

- **Primary Responsibilities:** Multi-currency company bank accounts, immutable bank statement imports, inter-bank transfers (with transfer-in-transit clearing), bank fees/interest, payment gateway clearing accounts & rolling reserves, walk-in cash registers/shifts (opening float, denomination closing count, two-person handover, cash-in-transit), petty cash imprest floats, staff cash advances, and unidentified receipt suspense tracking.
- **Data Ownership:** `bank_accounts`, `bank_statements`, `bank_statement_lines`, `bank_transfers`, `gateway_accounts`, `gateway_transactions`, `gateway_payouts`, `cash_registers`, `cashier_shifts`, `cash_handovers`, `petty_cash_funds`, `petty_cash_vouchers`, `staff_advances`.
- **Module Dependencies:** General Accounting (07), AR (11), AP (12), Reconciliation (14), Approval Management (30), Document Management (27).
- **Financial Posting Responsibilities:** Posts via Module 07: bank/till receipts, gateway clearing & net payout fees, transfer clearing, bank charges/interest, petty cash replenishment/expense, staff advance disbursement/liquidation, and approved cashier variance adjustments.
- **Security Boundaries:** Cashier cannot approve own cash variance or alter closed shift; internal bank transfers never post revenue; raw payment card credentials never stored.
- **Future API Endpoints:** `/api/v1/banking/accounts`, `/api/v1/banking/statements`, `/api/v1/banking/transfers`, `/api/v1/banking/gateways`, `/api/v1/cash/shifts`, `/api/v1/cash/petty-cash`.
- **Integration Events:** `bank.statement.imported`, `bank.transfer.settled`, `gateway.payout.received`, `cashier.shift.closed`, `cash.variance.approved`.
- **Audit Requirements:** Daily bank deposit custody evidence, signed denomination counts, immutable original statements with file hashes, and bank confirmations.
- **PostgreSQL Schema:** `finance`
- **Expected Implementation Phase:** Phase 10 (walk-in shift hooks shared with Phase 08).

### 14. Reconciliation (`reconciliation`)

- **Primary Responsibilities:** Automated & rule-assisted matching engine (1:1, 1:N, N:1) for bank statements vs GL, payment gateway captures/fees/payouts vs bank/GL, IATA BSP 3-way match (GDS/OTA vs BSP vs GL), direct airline statements vs AP/deposits, and subledger-to-GL control account tie-outs; exception ownership, ageing, tolerance rules, and sign-off snapshots.
- **Data Ownership:** `reconciliation_runs`, `reconciliation_matches`, `reconciliation_exceptions`, `reconciliation_snapshots`.
- **Module Dependencies:** General Accounting (07), Airline Finance (10), AR (11), AP (12), Banking & Cash (13), Approval Management (30).
- **Financial Posting Responsibilities:** Posts approved reconciling adjustments (e.g., bank charges, FX rounding within tolerance) strictly via Module 07.
- **Security Boundaries:** Tolerance limits controller-configured; unmatched exceptions cannot be silently written off; reconciliation snapshots immutable once approved.
- **Future API Endpoints:** `/api/v1/reconciliations/bank`, `/api/v1/reconciliations/gateway`, `/api/v1/reconciliations/bsp`, `/api/v1/reconciliations/control-accounts`, `/api/v1/reconciliations/exceptions`.
- **Integration Events:** `reconciliation.completed`, `reconciliation.exception.opened`, `reconciliation.approved`.
- **Audit Requirements:** Statement-date reconciliation snapshots, subsequent clearing evidence, exception resolution trail, and GL tie-out proofs.
- **PostgreSQL Schema:** `finance`
- **Expected Implementation Phase:** Phase 09 (BSP/Airline 3-way) & Phase 10 (Bank/Gateway/Control).

### 15. Procurement (`procurement`)

- **Primary Responsibilities:** Purchase requests (PR), quotation comparisons, budget availability checks, purchase orders (PO as off-ledger commitment), goods receipt notes (GRN) / service acceptance, 3-way matching (PO/GRN/Bill), partial deliveries, returns, and emergency procurement review workflows.
- **Data Ownership:** `purchase_requests`, `supplier_quotations`, `purchase_orders`, `purchase_order_lines`, `goods_receipts`, `service_acceptances`.
- **Module Dependencies:** AP (12), General Accounting (07), Inventory (18), Budget Management (23), Approval Management (30), Document Management (27).
- **Financial Posting Responsibilities:** POs do NOT post GL liability; optional GRNI (Goods Received Not Invoiced) accrual and reversal on bill posting routed through Module 07 per company policy.
- **Security Boundaries:** Requester cannot self-approve PO or confirm own GRN beyond threshold (SoD); emergency procurements flagged for retrospective audit review.
- **Future API Endpoints:** `/api/v1/procurement/requests`, `/api/v1/procurement/orders`, `/api/v1/procurement/receipts`.
- **Integration Events:** `procurement.po.approved`, `procurement.goods.received`, `procurement.match.completed`.
- **Audit Requirements:** End-to-end evidence chain from PR -> quotation -> PO -> GRN -> AP Bill -> Payment.
- **PostgreSQL Schema:** `business`
- **Expected Implementation Phase:** Phase 11.

### 16. Expense Management (`expenses`)

- **Primary Responsibilities:** Operating expenses (rent, utilities, GDS/API fees, marketing, insurance, audit, hosting), recurring expense draft schedules, OCR-assisted receipt draft extraction (duplicate & low-confidence flagging), employee expense claims (receipts, mileage, cost centre), tax-deductibility tagging, and prepayment/accrual hand-off.
- **Data Ownership:** `expense_entries`, `recurring_expense_schedules`, `employee_claims`, `employee_claim_lines`, `ocr_draft_extractions`.
- **Module Dependencies:** General Accounting (07), AP (12), Banking & Cash (13), Payroll & HR (17), Tax & Compliance (22), Document Management (27), Approval Management (30).
- **Financial Posting Responsibilities:** Routes approved expenses, recurring bills, claims, accruals, and prepaid amortisations through Module 07.
- **Security Boundaries:** OCR outputs strictly draft-only; recurring bills require review before posting; claimants cannot approve own claims.
- **Future API Endpoints:** `/api/v1/expenses`, `/api/v1/expenses/recurring`, `/api/v1/expenses/claims`.
- **Integration Events:** `expense.approved`, `expense.claim.approved`, `expense.recurring.generated`.
- **Audit Requirements:** Mandatory supporting receipt attachment, approval record, cost-centre tag, and tax-deductibility flag.
- **PostgreSQL Schema:** `business`
- **Expected Implementation Phase:** Phase 11.

### 17. Payroll and HR (`payroll-hr`)

- **Primary Responsibilities:** Employee master records (effective-dated salary/contract history, residency/nationality/age/tax categories, independently verified bank details), attendance & leave inputs, salary advances & employee loans, payroll calculation engine using effective-dated Malaysian statutory rules (EPF/KWSP, SOCSO/PERKESO, EIS/SIP, PCB/MTD, applicable HRD Corp levy), immutable approved payroll runs, off-cycle adjustments, statutory remittance schedules & receipts, and EA Form / Form E / CP8D preparation data.
- **Data Ownership:** `employees`, `employee_compensation_versions`, `attendance_leave_records`, `employee_loans_advances`, `statutory_rule_versions`, `payroll_runs`, `payroll_run_items`, `statutory_remittances`, `annual_remuneration_forms`.
- **Module Dependencies:** Company (03), Department (05), General Accounting (07), Banking & Cash (13), Expense Management (16), Tax & Compliance (22), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: gross salary expense, net salary payable, employee statutory deductions, separate employer statutory expense & payables, salary loan recoveries, and separate net-pay vs statutory-remittance bank settlements.
- **Security Boundaries:** Highest PII/confidentiality tier—restricted HR/Payroll RBAC; salary visibility blocked for non-HR roles; log redaction enforced; payroll approval strictly separated from bank release; effective-dated statutory tables prevent silent historical recalculation.
- **Future API Endpoints:** `/api/v1/payroll/employees`, `/api/v1/payroll/runs`, `/api/v1/payroll/remittances`, `/api/v1/payroll/statutory-forms`.
- **Integration Events:** `payroll.run.approved`, `payroll.run.posted`, `payroll.remittance.acknowledged`.
- **Audit Requirements:** Employee master change audit log, variance review evidence, statutory authority acknowledgements, and annual reconciliation of EA/CP8D/Form E to GL.
- **PostgreSQL Schema:** `business`
- **Expected Implementation Phase:** Phase 11 (requires Gate 3 qualified Malaysian payroll/tax sign-off on statutory tables).

### 18. Inventory (`inventory`)

- **Primary Responsibilities:** Physical stock & office consumables/resale SKU register, perpetual inventory movements (receipts, consumption, inter-branch transfers without false revenue, goods-in-transit, stock counts, damaged/waste write-downs), approved costing valuation (FIFO / Weighted Average per policy), AND separate tracking of Travel Allotments (prepaid airline seat blocks / hotel blocks, release deadlines, utilisation, spoilage, impairment).
- **Data Ownership:** `inventory_items`, `inventory_locations`, `stock_movements`, `stock_count_sessions`, `travel_allotments`, `travel_allotment_allocations`.
- **Module Dependencies:** General Accounting (07), Procurement (15), Travel Operations (09), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: inventory purchases, consumption/COGS, approved count variances/write-downs, and allotment asset/prepayment recognition, consumption, or impairment.
- **Security Boundaries:** Negative stock prevented by transactional locks; inter-branch transfers prohibited from posting sales revenue; write-offs require approval.
- **Future API Endpoints:** `/api/v1/inventory/items`, `/api/v1/inventory/movements`, `/api/v1/inventory/counts`, `/api/v1/inventory/allotments`.
- **Integration Events:** `inventory.stock.received`, `inventory.stock.consumed`, `inventory.allotment.expired`.
- **Audit Requirements:** Perpetual stock-to-GL reconciliation, signed physical count sheets, and allotment spoilage/expiry audit trail.
- **PostgreSQL Schema:** `business`
- **Expected Implementation Phase:** Phase 11.

### 19. Fixed Assets (`fixed-assets`)

- **Primary Responsibilities:** Asset register (tag, class, acquisition cost, in-service date, residual value, useful life, branch, custodian, physical verification), capitalisation threshold enforcement, depreciation calculation schedules (accounting), parallel tax capital allowance register (initial/annual allowances for corporate tax), component tracking, asset transfers, impairment, revaluation (only if allowed by approved policy), and disposals.
- **Data Ownership:** `asset_categories`, `fixed_assets`, `asset_depreciation_schedules`, `asset_movements`, `asset_disposals`, `tax_capital_allowance_register`.
- **Module Dependencies:** Company (03), Branch (04), General Accounting (07), AP (12), Tax & Compliance (22), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: capitalisation, periodic depreciation, impairment, and disposal derecognition (cost, accumulated depreciation, proceeds, gain/loss).
- **Security Boundaries:** Disposal, useful-life change, and revaluation require controller approval; tax capital allowances remain separate from accounting depreciation journals.
- **Future API Endpoints:** `/api/v1/assets`, `/api/v1/assets/:id/depreciate`, `/api/v1/assets/:id/transfer`, `/api/v1/assets/:id/dispose`.
- **Integration Events:** `asset.capitalised`, `asset.depreciation.posted`, `asset.disposed`.
- **Audit Requirements:** Asset roll-forward tied to GL by asset class, physical verification logs, and disposal evidence.
- **PostgreSQL Schema:** `assets`
- **Expected Implementation Phase:** Phase 11.

### 20. Property and Rental (`property-rental`)

- **Primary Responsibilities:** Tenancy agreements (as lessee or lessor), office rental expenses, rental income billing, refundable rental deposits (kept separate from rent P&L), escalation clauses, service charges, renewal reminders, and framework-dependent lease accounting schedules (operating rent vs Right-of-Use asset & Lease Liability under MFRS 16 / MPERS classification).
- **Data Ownership:** `properties`, `tenancy_contracts`, `lease_schedules`, `rental_deposits`.
- **Module Dependencies:** Company (03), General Accounting (07), AR (11), AP (12), Document Management (27), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: refundable deposit assets/liabilities, operating rent expense/income, or ROU depreciation + lease interest + principal reduction.
- **Security Boundaries:** Lease classification requires accountant/controller approval under the company's active MPERS/MFRS framework.
- **Future API Endpoints:** `/api/v1/properties`, `/api/v1/tenancies`, `/api/v1/leases/schedules`.
- **Integration Events:** `tenancy.registered`, `lease.schedule.posted`, `tenancy.renewal.due`.
- **Audit Requirements:** Tenancy contract archive, lease-to-GL tie-out, and deposit confirmations.
- **PostgreSQL Schema:** `assets`
- **Expected Implementation Phase:** Phase 11.

### 21. Investments and Financing (`investments-financing`)

- **Primary Responsibilities:** Share investments, fixed deposits (maturity & accrued interest), dividend income & withholding tracking, framework-specific measurement (cost / amortised cost / fair value through P&L or OCI—no automatic mark-to-market), realised & unrealised gains/losses, company loans & hire-purchase facilities (principal vs interest split, current/noncurrent classification, covenant monitoring), and director/shareholder related-party accounts.
- **Data Ownership:** `investment_instruments`, `investment_holdings`, `investment_valuations`, `fixed_deposits`, `loan_facilities`, `loan_repayment_schedules`, `related_party_accounts`.
- **Module Dependencies:** Company (03), General Accounting (07), Banking & Cash (13), Approval Management (30), Document Management (27).
- **Financial Posting Responsibilities:** Posts via Module 07: investment acquisitions/disposals, dividend/interest accruals, approved fair-value/impairment movements, loan drawdowns (liability, never revenue), principal/interest repayments, and authorised related-party entries.
- **Security Boundaries:** Director/board authority required for investments, financing, and related-party movements; personal expenses never silently netted.
- **Future API Endpoints:** `/api/v1/investments`, `/api/v1/fixed-deposits`, `/api/v1/loans`, `/api/v1/related-parties`.
- **Integration Events:** `investment.traded`, `fixed_deposit.matured`, `loan.instalment.posted`, `related_party.transaction.posted`.
- **Audit Requirements:** Broker/bank/lender/director balance confirmations, covenant monitor, and statutory related-party disclosure support.
- **PostgreSQL Schema:** `assets`
- **Expected Implementation Phase:** Phase 11.

### 22. Tax and Compliance (`tax-compliance`)

- **Primary Responsibilities:** LHDN MyInvois e-Invoice orchestration (principal vs agent issuer decision log, individual/consolidated/self-billed/credit/debit/refund notes, blocking consolidation for flights/flight-inclusive packages per LHDN tourism guidance, queued submission, payload hash, validation polling, monthly doc-to-GL tie-out), SST supply classification & SST-02 working papers, corporate income tax computation schedules, CP204 instalment tracking, withholding tax (WHT) tracking for foreign suppliers/services, capital allowance tax schedules, and regulatory obligation calendar.
- **Data Ownership:** `tax_codes`, `tax_rate_versions`, `einvoice_documents`, `einvoice_submissions`, `sst_returns`, `corporate_tax_schedules`, `cp204_instalments`, `withholding_tax_records`, `compliance_calendar_items`.
- **Module Dependencies:** Company (03), General Accounting (07), Travel Operations (09), AR (11), AP (12), Fixed Assets (19), External Integrations (28), Approval Management (30).
- **Financial Posting Responsibilities:** Posts via Module 07: SST output/payable separation, WHT liabilities, CP204 prepayments, current & deferred tax provisions, and tax remittances. Failed MyInvois submissions NEVER silently delete posted GL journals.
- **Security Boundaries:** No blanket tax rate assumptions; tax reviewer sign-off required before external filing; MyInvois credentials strictly server-side with rotation support.
- **Future API Endpoints:** `/api/v1/tax/einvoices`, `/api/v1/tax/sst`, `/api/v1/tax/corporate`, `/api/v1/tax/cp204`, `/api/v1/tax/withholding`, `/api/v1/tax/calendar`.
- **Integration Events:** `tax.einvoice.queued`, `tax.einvoice.validated`, `tax.einvoice.rejected`, `tax.return.approved`.
- **Audit Requirements:** Signed rule decision logs, MyInvois validation UUIDs/links/payload hashes, official authority acknowledgements, and tax-to-GL reconciliations.
- **PostgreSQL Schema:** `compliance`
- **Expected Implementation Phase:** Phase 12 (tax schema hooks prepared from Phase 02 / Phase 08+).

### 23. Budget Management (`budgets`)

- **Primary Responsibilities:** Annual and periodic operating/capital budgets by legal company, branch, department, and COA account; versioned budget baselines & revisions; budget-versus-actual variance tracking; optional commitment checks against open POs.
- **Data Ownership:** `budget_versions`, `budget_lines`, `budget_revisions`.
- **Module Dependencies:** Company (03), Branch (04), Department (05), General Accounting (07), Procurement (15), Approval Management (30).
- **Financial Posting Responsibilities:** None (budgets are non-ledger management controls compared against authoritative GL actuals).
- **Security Boundaries:** Approved budget baselines immutable; revisions require finance/director approval.
- **Future API Endpoints:** `/api/v1/budgets`, `/api/v1/budgets/:id/variance`.
- **Integration Events:** `budget.approved`, `budget.threshold.exceeded`.
- **Audit Requirements:** Versioned budget approvals and variance exception logs.
- **PostgreSQL Schema:** `reporting`
- **Expected Implementation Phase:** Phase 13 (budget-check hook available to Procurement in Phase 11).

### 24. Financial Reporting (`financial-reporting`)

- **Primary Responsibilities:** Statutory & operational financial reports (covering the 100 Blueprint V2 report definitions): Trial Balance, Adjusted TB, General Ledger, P&L, Balance Sheet, Cash Flow Statement, Statement of Changes in Equity, Financial Statement Notes & Disclosures, Revenue Gross-to-Net Bridge, AR/AP/Wallet/Deposit/Commission Ageing, Multi-Company Consolidated Financials (group COA mapping, FX translation, intercompany elimination layer without altering local statutory books), and asynchronous PDF/Excel/CSV generation with snapshot versioning.
- **Data Ownership:** `report_definitions`, `report_snapshots`, `consolidation_groups`, `consolidation_mappings`, `consolidation_eliminations`, `saved_report_views`.
- **Module Dependencies:** General Accounting (07) + read projections across Modules 08–23, Background Worker (`apps/worker`), Document Management (27).
- **Financial Posting Responsibilities:** None in local company statutory ledgers; consolidation eliminations reside in a dedicated consolidation layer.
- **Security Boundaries:** Enforces company/branch/payroll RBAC on every query; every snapshot records timestamp, scope, and accounting basis; no cross-tenant aggregation leakage.
- **Future API Endpoints:** `/api/v1/reports/trial-balance`, `/api/v1/reports/pnl`, `/api/v1/reports/balance-sheet`, `/api/v1/reports/cash-flow`, `/api/v1/reports/consolidated`, `/api/v1/reports/exports`.
- **Integration Events:** `report.snapshot.published`, `report.export.completed`.
- **Audit Requirements:** Reproducible versioned report snapshots tied to closed GL balances with drill-down to source journal IDs.
- **PostgreSQL Schema:** `reporting`
- **Expected Implementation Phase:** Phase 06 (TB/GL/core statements), Phases 08–12 (operational/statutory reports), Phase 13 (full 100-report catalogue & consolidation).

### 25. Financial Intelligence (`financial-intelligence`)

- **Primary Responsibilities:** Management KPI dashboards (GBV vs statutory revenue, channel/branch/airline/route/agent/employee profitability, airline margin bridge, liquidity/current/quick ratios, DSO/DPO, BSP liquidity coverage, break-even analysis), rolling cash flow forecasting & stress scenarios, credit risk concentration, refund/ADM leakage detection, duplicate-payment & anomaly alerts, and read-only AI-assisted financial analysis with mandatory source transaction ID citations.
- **Data Ownership:** `kpi_definitions`, `kpi_snapshots`, `cash_forecasts`, `risk_alerts`, `ai_analysis_logs`.
- **Module Dependencies:** Financial Reporting (24), General Accounting (07), Travel Operations (09), Airline Finance (10), AR/AP/Banking (11–13), Budgets (23).
- **Financial Posting Responsibilities:** **STRICTLY READ-ONLY.** AI and analytics may NEVER post journals, alter balances, or auto-approve transactions.
- **Security Boundaries:** Must display data freshness, denominator definitions, and handle zero denominators cleanly; AI prompts/outputs must redact PII and exclude unauthorised company/payroll scopes.
- **Future API Endpoints:** `/api/v1/intelligence/kpis`, `/api/v1/intelligence/profitability`, `/api/v1/intelligence/cash-forecast`, `/api/v1/intelligence/risk-alerts`, `/api/v1/intelligence/ai-query`.
- **Integration Events:** `intelligence.risk_alert.raised`, `intelligence.forecast.refreshed`.
- **Audit Requirements:** Log AI queries, cited transaction IDs, and risk alert dispositions; distinguish estimates from actuals.
- **PostgreSQL Schema:** `reporting`
- **Expected Implementation Phase:** Phase 13.

### 26. Audit and Financial Closing (`audit-closing`)

- **Primary Responsibilities:** Month-end and year-end closing checklists, subledger-to-GL tie-out gates, period soft-lock/hard-lock orchestration, audit readiness tracking (internal completion metric—never claimed as audit opinion), PBC (Prepared By Client) request tracker, transaction sampling, external balance confirmation logs, scoped read-only External Auditor Workspace, audit queries, draft proposed audit adjustments (requiring management approval before posting via Module 07), append-only financial audit trail query/export, and signed Year-End Audit Pack generation (Folders A–G per Blueprint p. 72).
- **Data Ownership:** `close_checklists`, `close_checklist_items`, `financial_audit_events`, `audit_engagements`, `audit_pbc_requests`, `audit_queries`, `proposed_audit_adjustments`, `balance_confirmations`, `audit_pack_manifests`, `legal_holds`.
- **Module Dependencies:** General Accounting (07), Financial Configuration (06), Financial Reporting (24), Document Management (27), IAM (01), Approval Management (30).
- **Financial Posting Responsibilities:** Proposed audit adjustments remain drafts until management approves and routes them to Module 07; auditors CANNOT post.
- **Security Boundaries:** Append-only financial audit events protected against normal DB role UPDATE/DELETE; legal holds override retention deletion; auditor access time-limited and entity-scoped.
- **Future API Endpoints:** `/api/v1/audit/close-checklists`, `/api/v1/audit/trail`, `/api/v1/audit/engagements`, `/api/v1/audit/pbc`, `/api/v1/audit/queries`, `/api/v1/audit/packs`.
- **Integration Events:** `closing.period.completed`, `audit.adjustment.proposed`, `audit.pack.exported`, `audit.legal_hold.applied`.
- **Audit Requirements:** Self-auditing meta-layer; SHA-256 export manifests; Companies Act 2016 s245 7-year minimum retention governance.
- **PostgreSQL Schema:** `audit`
- **Expected Implementation Phase:** Phase 02–03 (append-only audit trail schema & core) & Phase 12 (closing centre & auditor workspace).

### 27. Document Management (`documents`)

- **Primary Responsibilities:** Central financial supporting-document repository backed by private Supabase Storage buckets; metadata registry in PostgreSQL (SHA-256 content hash, MIME/size validation, tenant/company ownership, entity linkage, retention category, legal-hold lock), authorised short-lived signed upload/download URLs, document versioning, and immutable raw import file archival (BSPlink, bank CSVs, tax acknowledgements).
- **Data Ownership:** `documents`, `document_versions`, `document_entity_links`, `document_access_logs`.
- **Module Dependencies:** IAM (01), Company (03), Audit & Closing (26).
- **Financial Posting Responsibilities:** None (provides immutable evidence URI + SHA-256 hash referenced by journals and subledgers).
- **Security Boundaries:** Private buckets ONLY; signed URLs short-lived (e.g., 60–300 s); MIME/magic-byte validation; legal hold blocks deletion; access logged per user and document.
- **Future API Endpoints:** `/api/v1/documents/upload-intent`, `/api/v1/documents/:id/download-url`, `/api/v1/documents/:id/links`.
- **Integration Events:** `document.uploaded`, `document.linked`, `document.access.logged`.
- **Audit Requirements:** Access logs, SHA-256 tamper verification, and retention/disposal approval records.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 03 (database tables in Phase 02; storage contracts established in Phase 01).

### 28. External Integrations (`integrations`)

- **Primary Responsibilities:** Inbound/outbound connector framework with signed webhook verification, schema validation, payload hashing, idempotent inbox (`integration_inbox_events`), transactional outbox dispatcher (`outbox_events`), dead-letter queues (DLQ), retry budgets, credential rotation references, and exception registers for: Sabre GDS, Flyseri OTA, IATA BSP/BSPlink files, direct airline APIs/files, payment gateways, banks, LHDN MyInvois, OCR document scanning, and AI services.
- **Data Ownership:** `integration_connections`, `integration_inbox_events`, `outbox_events`, `integration_sync_runs`, `integration_dead_letters`.
- **Module Dependencies:** Travel Operations (09), Airline Finance (10), Banking & Cash (13), Tax & Compliance (22), Document Management (27), Background Worker (`apps/worker`).
- **Financial Posting Responsibilities:** None directly; transforms validated, deduplicated external events into domain commands consumed by owning business modules, which then post via Module 07.
- **Security Boundaries:** Zero assumed external API entitlement until provider-authorised and tested; verifies webhook HMAC signatures; prevents replay attacks; retries check external status first to avoid duplicate ticket issues or duplicate payments.
- **Future API Endpoints:** `/api/v1/integrations/webhooks/:provider`, `/api/v1/integrations/connections`, `/api/v1/integrations/exceptions`, `/api/v1/integrations/dead-letters/:id/replay`.
- **Integration Events:** `integration.event.ingested`, `integration.event.quarantined`, `integration.dlq.replayed`.
- **Audit Requirements:** Preserves raw payload hash, ingestion timestamp, correlation ID, source totals, and manual replay operator identity.
- **PostgreSQL Schema:** `integration`
- **Expected Implementation Phase:** Phase 05 (outbox core), Phase 08 (Flyseri/Gateway), Phase 09 (Sabre/BSPlink), Phase 10 (Bank CSV), Phase 12 (MyInvois), Phase 13 (OCR/AI).

### 29. Notifications (`notifications`)

- **Primary Responsibilities:** Multi-channel operational and compliance alerts (in-app, email) for approval queues, BSP remittance deadlines, guarantee/tenancy/contract expiries, reconciliation exceptions, period-close tasks, statutory filing calendars, and security alerts.
- **Data Ownership:** `notification_templates`, `notifications`, `notification_delivery_logs`, `user_notification_preferences`.
- **Module Dependencies:** IAM (01), Approval Management (30), Background Worker (`apps/worker`), all domain modules via integration events.
- **Financial Posting Responsibilities:** None.
- **Security Boundaries:** Never include confidential financial attachments, raw passwords, full bank numbers, or payroll figures in email bodies; link back to authenticated ERP routes.
- **Future API Endpoints:** `/api/v1/notifications`, `/api/v1/notifications/:id/read`, `/api/v1/notifications/preferences`.
- **Integration Events:** Consumes domain events; emits `notification.dispatched`, `notification.failed`.
- **Audit Requirements:** Delivery log for compliance/escalation alerts.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 08 (core event dispatch hooks prepared in Phase 05).

### 30. Approval Management (`approvals`)

- **Primary Responsibilities:** Configurable, amount-threshold and entity-scoped maker-checker approval workflows across journals, credit limits/overrides, refunds, BSP remittances, AP payment vouchers/batches, vendor bank changes, cashier variances, write-offs, payroll runs, asset disposals, and period reopenings; delegation/cover policies for absences.
- **Data Ownership:** `approval_policies`, `approval_requests`, `approval_steps`, `approval_decisions`, `approval_delegations`.
- **Module Dependencies:** IAM (01), Company (03), Notifications (29).
- **Financial Posting Responsibilities:** Gatekeeper—supplies verifiable `approvalRequestId` required by Module 07 and payment/closing workflows before execution.
- **Security Boundaries:** Enforces strict SoD (`approverUserId !== requesterUserId`) at both application and database check level; prevents concurrent double-approval via optimistic/pessimistic locking.
- **Future API Endpoints:** `/api/v1/approvals/policies`, `/api/v1/approvals/inbox`, `/api/v1/approvals/:id/approve`, `/api/v1/approvals/:id/reject`.
- **Integration Events:** `approval.requested`, `approval.approved`, `approval.rejected`, `approval.escalated`.
- **Audit Requirements:** Immutable decision history with actor, timestamp, rationale, threshold rule version, and linked entity snapshot hash.
- **PostgreSQL Schema:** `platform`
- **Expected Implementation Phase:** Phase 03 (core RBAC/SoD approval engine; extended across Phases 05–12).

### 31. System Administration (`system-admin`)

- **Primary Responsibilities:** Health/liveness/readiness monitoring, worker queue & job telemetry, feature flags per tenant/environment, operational maintenance banners, retention/archival job orchestration, and emergency break-glass access governance.
- **Data Ownership:** `system_feature_flags`, `system_job_schedules`, `emergency_access_logs`.
- **Module Dependencies:** IAM (01), Tenant Management (02), Observability (`@erp/observability`), Background Worker (`apps/worker`).
- **Financial Posting Responsibilities:** None. Platform admins CANNOT bypass ledger immutability or accounting engine rules.
- **Security Boundaries:** Strictly platform-admin / SRE restricted; break-glass access time-limited, dual-logged, and alerted.
- **Future API Endpoints:** `/api/v1/health/live`, `/api/v1/health/ready`, `/api/v1/admin/queues`, `/api/v1/admin/feature-flags`.
- **Integration Events:** `system.emergency_access.activated`, `system.feature_flag.changed`.
- **Audit Requirements:** Security audit log for all administrative, flag, and break-glass actions.
- **PostgreSQL Schema:** `config`
- **Expected Implementation Phase:** Phase 01 / 01B (Health endpoints & system foundation) -> expanded across Phases 02–13.
