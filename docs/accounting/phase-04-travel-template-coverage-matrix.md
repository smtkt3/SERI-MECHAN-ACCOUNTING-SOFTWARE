# Phase 04A — Travel Agency Account Template Coverage & Control-Account Matrix

> **Template Audited:** `MY_TRAVEL_AGENCY_ILLUSTRATIVE` | Version: `1.0.0` | Jurisdiction: `MY` | Industry: `travel_agency`
> **Professional Approval Status:** `is_accountant_approved = false` (**Unapproved Illustrative Starter Template — Requires Qualified Malaysian Chartered Accountant Sign-Off**)
> **Audit Correction Note (Phase 04A Section 8):** Direct programmatic SQL verification of `accounting.account_template_items` in Migration 06 corrected the earlier Phase 04 report estimate (`14/75/18/3`) and Migration 06 header comment (`78`): the authoritative seeded counts are **`89` total accounts = `18` group headers (`is_posting_account = false`), `71` posting accounts (`is_posting_account = true`), `20` control-account candidates (`is_control_account = true` covering 20/20 `control_account_purpose` enums), and `3` explicit contra accounts (`is_contra = true`)**.

---

## 1. Exact Verified Template Composition (`MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0`)

| Root Classification           |     Group Headers (`is_posting = false`) | Posting Accounts (`is_posting = true`) | Control Candidates (`is_control = true`) | Contra Accounts (`is_contra = true`) |  Total |
| ----------------------------- | ---------------------------------------: | -------------------------------------: | ---------------------------------------: | -----------------------------------: | -----: |
| **Asset (`1000`–`1999`)**     | 6 (`1000, 1100, 1120, 1200, 1300, 1500`) |                                     23 |                                        7 |                     2 (`1219, 1590`) | **29** |
| **Liability (`2000`–`2999`)** |       5 (`2000, 2100, 2200, 2300, 2500`) |                                     14 |                                        9 |                                    0 | **19** |
| **Equity (`3000`–`3999`)**    |                               1 (`3000`) |                                      4 |                                        2 |                                    0 |  **5** |
| **Income (`4000`–`4999`)**    |                         2 (`4000, 4500`) |                                     12 |                                        1 |                           1 (`4190`) | **14** |
| **Expense (`5000`–`8999`)**   |             4 (`5000, 5100, 6000, 7000`) |                                     18 |                                        1 |                                    0 | **22** |
| **Total Verified**            |                                   **18** |                                 **71** |                                   **20** |                                **3** | **89** |

> **Core Travel Accounting Boundary Confirmed:** Zero accounts in the template recognise gross pass-through airline ticket sales as automatic revenue. Customer advances (`2220`) and B2B agent wallet top-ups (`2210`) are strictly **Liabilities**, airline prepaid deposits (`1310`) are strictly **Assets**, and IATA BSP Payable (`2110`) is strictly segregated from Direct Airline Payable (`2120`).

---

## 2. Complete 20-Purpose Control-Account Coverage Matrix

All **20 of 20** `accounting.control_account_purpose` enum values have an exact 1:1 suggested candidate in `MY_TRAVEL_AGENCY_ILLUSTRATIVE` v`1.0.0`. Note that template application creates the accounts in `accounting.accounts` with `is_control_account = true`, while **company-specific bindings in `accounting.control_account_mappings` remain explicitly operator-configured** (never silently auto-activated without review):

| #   | `control_account_purpose`    | Required Class    | Template Code & Name                               | Mandatory in Readiness?        | Accountant / Policy Dependency                                            |
| --- | ---------------------------- | ----------------- | -------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------- |
| 1   | `trade_receivables`          | `asset`           | `1210` Trade Receivables Control                   | **Yes**                        | Gate B (`ACC-06`)                                                         |
| 2   | `b2b_agent_receivables`      | `asset`           | `1211` B2B Agent Receivables Control               | Optional (Recommended)         | Gate B (`ACC-06`, B2B credit terms)                                       |
| 3   | `airline_deposits`           | `asset`           | `1310` Airline Deposits Control                    | **Yes**                        | Gate B (`ACC-06`, Asset never expense)                                    |
| 4   | `airline_refunds_receivable` | `asset`           | `1220` Airline Refunds Receivable Control          | Optional (Recommended)         | Gate B (`ACC-06`)                                                         |
| 5   | `payment_gateway_clearing`   | `asset`           | `1140` B2C Payment Gateway Clearing                | Optional (Recommended)         | Per-gateway sub-accounts optional via `scope_qualifier`                   |
| 6   | `bank_clearing`              | `asset`           | `1130` Bank Clearing & Transfer-in-Transit         | Optional (Recommended)         | Per-bank sub-accounts optional                                            |
| 7   | `trade_payables`             | `liability`       | `2130` Trade & Supplier Payables Control           | **Yes**                        | Gate B (`ACC-06`)                                                         |
| 8   | `agent_wallet_liabilities`   | `liability`       | `2210` B2B Agent Wallet Liabilities Control        | **Yes**                        | Gate B (`ACC-06`, Liability never revenue)                                |
| 9   | `customer_advances`          | `liability`       | `2220` Customer Advance Payments Control           | **Yes**                        | Gate B (`ACC-06`, Liability never revenue)                                |
| 10  | `iata_bsp_payable`           | `liability`       | `2110` IATA BSP Payable Control                    | **Yes**                        | Gate B (`ACC-06`, Distinct from Direct Airline)                           |
| 11  | `direct_airline_payable`     | `liability`       | `2120` Direct Airline Payable Control              | **Yes**                        | Gate B (`ACC-06`, Distinct from BSP)                                      |
| 12  | `customer_refunds_payable`   | `liability`       | `2230` Customer Refunds Payable Control            | Optional (Recommended)         | Gate B (`ACC-06`)                                                         |
| 13  | `payroll_payable`            | `liability`       | `2320` Payroll Payable Control                     | Optional (Phase 11 req)        | Gate 3 Payroll workshop                                                   |
| 14  | `statutory_liabilities`      | `liability`       | `2330` Statutory Contributions Payable Control     | Optional (Phase 11 req)        | Companies often split EPF/SOCSO/EIS/PCB/HRD sub-accounts                  |
| 15  | `tax_payable`                | `liability`       | `2340` Tax Payable Control (SST / Corporate / WHT) | Optional (Phase 12 req)        | Companies MUST split SST Output vs Corporate Tax vs WHT prior to Phase 12 |
| 16  | `fx_gains`                   | `income`          | `4540` Foreign Exchange Gains Control              | Optional (Multi-currency)      | Gate B (`ACC-10`, split realised vs unrealised if required)               |
| 17  | `fx_losses`                  | `expense`         | `7110` Foreign Exchange Losses Control             | Optional (Multi-currency)      | Gate B (`ACC-10`, split realised vs unrealised if required)               |
| 18  | `retained_earnings`          | `equity`          | `3200` Retained Earnings Control                   | **Yes**                        | Gate B (`ACC-06`)                                                         |
| 19  | `suspense`                   | `asset` (policy)  | `1390` Suspense Clearing Account (Controlled)      | Optional (Never auto-fallback) | Explicit controlled temporary clearing only                               |
| 20  | `opening_balance_clearing`   | `equity` (policy) | `3900` Opening Balance Clearing Control            | Optional (Phase 06 cutover)    | Must reconcile to `0.00` after cutover                                    |

---

## 3. Reconciliation Against All 14 Posting Event Bindings (`accounting.posting_event_code`)

| #   | `posting_event_code`      | Illustrative Template Candidate Accounts                                                                   | Additional Accounts / Policy Decisions Required Before Go-Live                                                                 |
| --- | ------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `b2b_credit_ticket_sale`  | `1211` B2B Agent Rec, `2110`/`2120` BSP/Direct Airline Pay, `4110` Airline Comm, `4120` Ticket Service Fee | Requires Principal vs Agent policy (`ACC-05`); separate net agent vs gross principal accounts if applicable                    |
| 2   | `b2b_wallet_ticket_sale`  | `2210` B2B Wallet Liab, `2110`/`2120` BSP/Direct Airline Pay, `4110`, `4120`                               | Requires wallet deduction rule & refundable security deposit separation (`2215` if B2B security deposits held separately!)     |
| 3   | `b2c_card_payment`        | `1140` Gateway Clearing, `2220` Customer Advances, `5130` Gateway MDR Fees                                 | Requires gateway rolling reserve asset account if acquirer holds rolling reserves (manual addition)                            |
| 4   | `walk_in_cash_sale`       | `1110` Cash in Hand, `2220` Customer Advances, `4120`/`4150`                                               | Requires branch cash-in-transit & cash over/short variance account (manual addition in Phase 08/10)                            |
| 5   | `airline_settlement`      | `2120` Direct Airline Pay, `1310` Airline Deposits, `1121`/`1122` Bank                                     | Requires per-currency bank accounts & realised FX (`4540`/`7110`)                                                              |
| 6   | `iata_bsp_remittance`     | `2110` IATA BSP Payable, `1121`/`1122` Bank, `6330` Bank Charges                                           | Requires ADM/ACM recoverable receivable & ADM expense accounts if agency separates ADM leakage (manual addition in Phase 09)   |
| 7   | `agent_deposit`           | `1121`/`1122` Bank, `2210` B2B Agent Wallet Liabilities                                                    | Add separate `B2B Refundable Security Deposits (Liability)` if agency collects non-spendable credit collateral                 |
| 8   | `customer_refund`         | `2220` Customer Advances, `2230` Customer Refunds Payable, `4120`/`4190`, `1121`                           | Requires refund penalty income vs service fee reversal policy (`ACC-05`)                                                       |
| 9   | `airline_refund`          | `1220` Airline Refunds Receivable, `2110`/`2120`, `1121`/`1310`                                            | Requires commission clawback account / mapping (Phase 09)                                                                      |
| 10  | `payroll`                 | `6110` Salaries, `6120` Employer Statutory, `2320` Payroll Payable, `2330` Statutory Payable               | Split `2330` into EPF/SOCSO/EIS/PCB/HRD sub-accounts & add Staff Advances Receivable (`1355`) before Phase 11                  |
| 11  | `office_rent`             | `6210` Office Rental, `1330` Refundable Rental Deposits, `2130` Trade Payables                             | If entity elects **MFRS** (`ACC-01`), add **MFRS 16 Right-of-Use Asset** & **Lease Liability (Current/Non-Current)** accounts! |
| 12  | `fixed_asset_acquisition` | `1510` Office Equipment, `1520` Furniture/Renovation, `2130`/`1121`                                        | Add Motor Vehicles (`1530`) or Computer Software/Intangibles (`1540`) per company capitalisation policy                        |
| 13  | `depreciation`            | `6360` Depreciation Expense, `1590` Accumulated Depreciation (Contra)                                      | Split `1590` by asset class (`1591` Equipment, `1592` Renovation) for statutory audit schedules                                |
| 14  | `investment_income`       | `4520` Dividend & Investment Income, `4530` Interest Income, `1610` Investments/FDs, `1121`                | Add FVOCI Reserve (`3310`) or Fair-Value Gain/Loss accounts if MFRS 9 / MPERS Sec 11/12 applies (`ACC-01`)                     |

---

## 4. Explicit Gaps Requiring Company Customisation or Gate B Accountant Sign-Off

The following statutory/operational accounts are deliberately NOT hardcoded into the generic starter template because they depend on Seri Mechan Travel Sdn. Bhd.'s confirmed accounting policies (Gate B / Gate 3):

1. **Malaysian Tax Sub-Accounts:** Separate `SST Output Tax Payable`, `Corporate Income Tax Payable`, `Deferred Tax Liability/Asset`, and `Withholding Tax Payable` (currently grouped under `2340` placeholder).
2. **Malaysian Payroll Sub-Accounts:** Separate `EPF Payable`, `SOCSO Payable`, `EIS Payable`, `PCB/MTD Payable`, `HRD Corp Levy Payable`, and `Staff Salary Advances Receivable`.
3. **MFRS 16 Lease Accounts (Conditional on `ACC-01`):** `Right-of-Use Assets`, `Accumulated Amortisation — ROU`, and `Lease Liabilities (Current & Non-Current)` if MFRS is adopted instead of MPERS.
4. **Travel Sub-Accounts (Conditional on Operations):** Separate `B2B Refundable Security Deposits (Liability)`, `Payment Gateway Rolling Reserve (Asset)`, `ADM Recoverable from Agents (Asset)`, `ADM Absorbed Expense`, `Cash Over/Short`, and per-bank / per-currency operating bank accounts.
5. **Realised vs Unrealised FX Split (Conditional on `ACC-10`):** Splitting `4540` / `7110` into Realised vs Unrealised FX Gains/Losses prior to Phase 06 month-end FX revaluation.
