# Accounting Invariants, Precision & Policy Governance

> **Authority:** Non-negotiable engineering invariants governing all financial calculations, ledger postings, multi-currency translation, and travel accounting lifecycles. Any unresolved accounting policy requires formal sign-off from a qualified Malaysian accountant before production activation.

---

## 1. Monetary Precision & Rounding Policy

JavaScript IEEE-754 `number` arithmetic (`+`, `-`, `*`, `/`, `parseFloat`, `Number`) is **strictly prohibited** for all authoritative financial amounts, rates, and quantities.

### 1.1 Mandatory Precision Matrix

| Quantity Category                                          | PostgreSQL Type                                                        | Application Type (`Decimal.js`)             | API JSON Wire Format                                           | Notes                                                                                                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Monetary Amount (Ledger / Base & Transaction Currency)** | `NUMERIC(20, 4)`                                                       | `Decimal` (internal precision >= 28 digits) | Exact decimal string (`"1250.50"`, `"1250.5000"`)              | Supports 0-decimal (JPY/KRW), 2-decimal (MYR/USD/SGD), and 3-decimal (KWD/BHD/OMR) ISO-4217 currencies plus 2 extra sub-minor guard digits |
| **Posted Ledger Final Line Amount**                        | `NUMERIC(20, 4)` (rounded to currency minor units at posting boundary) | `Decimal`                                   | Exact decimal string                                           | Must sum strictly to `0` net (`SUM(base_debit) = SUM(base_credit)`)                                                                        |
| **Exchange Rate (FX)**                                     | `NUMERIC(20, 10)`                                                      | `Decimal`                                   | Exact decimal string (`"4.4725000000"`)                        | Preserves BNM / bank / card settlement precision without truncation                                                                        |
| **Tax Rate / Statutory Rate**                              | `NUMERIC(10, 6)`                                                       | `Decimal`                                   | Exact decimal string (`"0.080000"` for 8% — illustrative only) | Stored as decimal fraction (`0.08`, not `8`) with explicit effective date range                                                            |
| **Interest Rate (Annual / Effective)**                     | `NUMERIC(10, 6)`                                                       | `Decimal`                                   | Exact decimal string                                           | Supports effective interest rate (EIR) amortisation schedules                                                                              |
| **Discount Rate / Percentage**                             | `NUMERIC(10, 6)`                                                       | `Decimal`                                   | Exact decimal string                                           | Explicit percentage vs flat-amount type tag                                                                                                |
| **Unit Price / Fare Component**                            | `NUMERIC(20, 6)`                                                       | `Decimal`                                   | Exact decimal string                                           | Prevents intermediate per-unit truncation before line totals                                                                               |
| **Quantity / Weight / Units**                              | `NUMERIC(18, 6)`                                                       | `Decimal`                                   | Exact decimal string                                           | Supports fractional stock units, share units, and allotment allocations                                                                    |

### 1.2 Rounding Boundaries (Pending Accountant Confirmation — POL-04)

- **Intermediate Calculations:** NEVER round intermediate products (e.g., `quantity * unit_price * fx_rate * tax_rate`) prematurely to 2 decimal places. Compute at the isolated `FINANCIAL_WORKING_PRECISION` of 80 significant digits.
- **Approved Rounding Boundaries:** Round ONLY at explicit accounting boundaries:
  1. Document line net/tax totals according to currency minor units (MYR = 2 decimal places).
  2. Base-currency journal line translation (`base_amount = round(txn_amount * fx_rate, base_currency_scale)`), allocating any single-cent multi-line FX rounding residual to an approved FX rounding difference account rather than allowing an unbalanced journal.
  3. Statutory payroll/tax remittance outputs according to each statutory agency's official rounding rule (e.g., KWSP/PERKESO/LHDN PCB rules — never generic rounding).
- **Default Proposed Mode:** `Decimal.ROUND_HALF_UP` (configurable per company policy after external auditor sign-off; alternatives such as `ROUND_HALF_EVEN` supported cleanly by `@erp/financial-math` in Phase 02).

---

## 2. Double-Entry General Ledger Invariants

Every posted journal entry MUST satisfy all of the following inside a **single PostgreSQL ACID transaction**:

1. **Balance Invariant:** `SUM(base_debit) === SUM(base_credit)` and `SUM(base_debit) > 0` for the legal company's base currency. Each journal line MUST have `debit >= 0`, `credit >= 0`, and NOT both `> 0` (enforced via PostgreSQL `CHECK` constraints).
2. **Company Ownership:** Every account referenced in `journal_lines` MUST belong to the exact `tenant_id` and `company_id` of `journal_headers`.
3. **Account Eligibility:** Account MUST be `status = 'ACTIVE'`, `is_postable = true` (no posting to summary/header nodes), and if `is_control_account = true`, direct manual posting MUST be rejected unless executed by an approved subledger module or authorised migration workflow, with mandatory `subledger_party_id`.
4. **Period Lock Integrity:** Lock the target `accounting_periods` row (`FOR SHARE` or `FOR UPDATE` during close) inside the same transaction; verify `accounting_date` falls within an `OPEN` period (or authorised reopen scope with explicit permission and audit reason).
5. **Currency & FX Completeness:** Every line records `transaction_currency`, `exchange_rate`, `exchange_rate_date`, `exchange_rate_source`, `txn_debit`, `txn_credit`, `base_debit`, `base_credit`.
6. **Idempotency & Deduplication:** Unique constraint on `(company_id, source_module, source_event_id)` or `(company_id, idempotency_key)` prevents duplicate posting on retries/webhooks.
7. **Approval Gate:** Manual, adjustment, and threshold-exceeding journals require a verified `approval_request_id` with `approver_id !== preparer_id` (Segregation of Duties).
8. **Immutability:** Once `status = 'POSTED'`, `journal_headers` and `journal_lines` MUST NOT be updated or deleted (enforced via PostgreSQL trigger / role permissions in Phase 02). Corrections occur exclusively via linked reversal journals, adjustment journals, credit notes, or debit notes.
9. **Atomic Outbox:** Downstream subledger/reporting/integration events are written to `outbox_events` inside the **same** database transaction.
10. **No Direct Balance Edits:** Derived `gl_period_balances` or summary views are maintained strictly from posted `journal_lines` and must be 100% rebuildable from immutable journal lines.

---

## 3. Travel Accounting Independent State Model

Travel transactions MUST NOT collapse operational, payment, fulfilment, tax, and accounting lifecycles into a single status flag. Every order/ticket tracks **9 independent status dimensions**:

| #   | Dimension                       | Representative States                                                                           | Critical Accounting Rule                                                                                                                               |
| --- | ------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `booking_status`                | `DRAFT`, `RESERVED`, `CONFIRMED`, `CANCELLED`                                                   | A PNR or confirmed booking does NOT create earned revenue or issued ticket liability.                                                                  |
| 2   | `customer_payment_status`       | `UNPAID`, `CAPTURED_PENDING_CLEARING`, `PARTIALLY_PAID`, `PAID`, `REFUNDED`, `CHARGED_BACK`     | Captured customer money before fulfilment is a **Customer Advance Liability** (or Agent Wallet Liability), never earned revenue.                       |
| 3   | `ticket_issuance_status`        | `NOT_ISSUED`, `ISSUE_PENDING`, `ISSUED`, `VOIDED`, `REISSUED`, `ISSUE_FAILED`                   | Payment success does NOT guarantee ticket issuance; failed issuance retains advance liability for safe retry or refund.                                |
| 4   | `service_fulfilment_status`     | `PENDING`, `VOUCHERED`, `VISA_SUBMITTED`, `DEPARTED`, `COMPLETED`, `NO_SHOW`                    | Tracks contractual milestone (e.g., visa submission does NOT assume approval; tour departure / hotel stay triggers principal milestone).               |
| 5   | `supplier_settlement_status`    | `UNBILLED`, `BSP_BILLED`, `DIRECT_PAYABLE`, `DEPOSIT_APPLIED`, `SETTLED`, `DISPUTED`            | BSP-settled liabilities MUST remain separate from direct airline liabilities even for the same carrier. Airline deposits are **Assets** until applied. |
| 6   | `accounting_recognition_status` | `DEFERRED`, `RECOGNISED_AGENT`, `RECOGNISED_PRINCIPAL`, `REVERSED`, `ADJUSTED`                  | Gross Booking Value (GBV) is tracked operationally and NEVER posted as statutory revenue for agent-model sales.                                        |
| 7   | `refund_status`                 | `NONE`, `REQUESTED`, `SUPPLIER_PENDING`, `APPROVED`, `PAID_TO_CUSTOMER`, `REJECTED`             | Track customer refund liability and airline refund receivable independently; never wait for airline cash to record a known customer obligation.        |
| 8   | `reconciliation_status`         | `UNMATCHED`, `PARTIAL_MATCH`, `MATCHED`, `EXCEPTION_OPEN`, `RECONCILED`                         | 3-way match (GDS/OTA vs BSP/Statement vs GL) reconciles liabilities without double-posting.                                                            |
| 9   | `einvoice_status`               | `NOT_APPLICABLE`, `SUPPLIER_ISSUED`, `DRAFT`, `SUBMITTED`, `VALIDATED`, `REJECTED`, `CANCELLED` | Tax document date != accounting recognition date; failed MyInvois submission NEVER deletes a posted GL journal.                                        |

---

## 4. Multi-Currency & FX Governance

- Each legal company defines one immutable functional/base currency (`MYR` for Seri Mechan Travel Sdn. Bhd.).
- Historical FX rates are versioned and preserved permanently (`exchange_rates` with `source`, `effective_date`, `rate_type`). Updating today's FX rate NEVER mutates historical journals.
- Realised FX gain/loss is calculated on settlement of foreign-currency AR, AP, wallet, deposit, or bank balances against their historical carrying MYR value.
- Unrealised FX gain/loss is generated by reproducible period-end revaluation runs on open monetary items (with controlled auto-reversal or carrying-value tracking per approved accounting policy to avoid double counting).
- Foreign entity translation differences during group consolidation are recorded strictly in the consolidation layer (OCI / foreign currency translation reserve), never mixed with transaction FX in local statutory books.

---

## 5. MPERS vs MFRS Governance

- Do NOT assume every Malaysian `Sdn. Bhd.` qualifies for MPERS (entities with public accountability or certain group structures require MFRS).
- Each legal company records its active `accounting_framework` (`MPERS` | `MFRS`) with an `effective_from` date and controller/auditor approval reference.
- Framework-sensitive modules (Leases — operating vs MFRS 16 ROU/liability; AR Impairment — incurred loss vs MFRS 9 ECL; Investments — cost/fair value P&L vs OCI; Revenue — MPERS Sec 23 vs MFRS 15 principal/agent) read the company's versioned policy record rather than hardcoding a single framework.
- Transitioning between MPERS and MFRS is a controlled, audited framework-transition project with opening equity adjustment support — never an unchecked dropdown toggle.

---

## 6. Qualified Malaysian Accountant Sign-Off Checklist (Required Before Phase 02 Go-Live)

- [ ] Confirm MPERS vs MFRS adoption for Seri Mechan Travel Sdn. Bhd.
- [ ] Approve production Chart of Accounts (`1000–8999`) and statutory financial statement line mappings.
- [ ] Approve Principal vs Agent determination matrix across all travel product lines.
- [ ] Approve rounding mode (`ROUND_HALF_UP` vs `ROUND_HALF_EVEN`) and official FX rate source.
- [ ] Approve the 64+ automated posting rule templates (including tax-inclusive and partial-exchange scenarios).
- [ ] Approve AR impairment, ADM provision, lease, inventory costing, fixed-asset capitalisation/depreciation, and investment measurement policies.
- [ ] Approve month-end/year-end closing checklist and post-close reopening governance.
