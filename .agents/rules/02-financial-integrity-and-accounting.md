# Workspace Rule 02 — Financial Integrity & Accounting Invariants

Applies to all accounting, travel, treasury, payroll, tax, and reporting modules.

## Monetary Precision

1. **Zero Floating-Point Money:** Never represent or compute authoritative monetary values, exchange rates, tax rates, discounts, interest rates, percentages, unit prices, or quantities with JavaScript `number` arithmetic.
2. **Authoritative Types:**
   - Application layer: `@erp/financial-math` (`Decimal.clone({ precision: FINANCIAL_WORKING_PRECISION })` isolated 80-significant-digit constructor — zero global mutation, constructed strictly from exact decimal strings).
   - Database layer: PostgreSQL `NUMERIC(p, s)` (`20,4` money, `20,6` unit prices, `20,10` FX rates, `18,6` quantities, `10,6` rate fractions).
   - API layer: Exact decimal strings validated with Zod (`MonetaryAmountStringSchema`, `ExchangeRateStringSchema` in `@erp/contracts`).
3. **Rounding Boundaries & Policy Readiness:** Never blindly round intermediate calculations to 2 decimal places. Apply explicit `half_up` / `half_even` rounding only at approved boundaries using ISO 4217 currency minor units (`0`/`2`/`3` decimals). Keep technical configuration readiness strictly distinct from qualified Malaysian Chartered Accountant approval (`is_accountant_approved = false` on illustrative starter templates).

## Ledger & Posting Rules

1. **Single Posting Gateway:** All ledger postings MUST go through the central accounting engine (Phase 05+). Direct mutations to GL lines or account balance tables are strictly forbidden.
2. **Balanced Double-Entry:** Every posted journal MUST satisfy `SUM(base_debit) === SUM(base_credit)` in the legal company's base currency inside an atomic PostgreSQL transaction.
3. **Immutability:** Posted journal headers and lines are immutable. Corrections require linked reversal entries, adjustment journals, credit notes, or debit notes.
4. **Period Controls:** Validate period open status and lock period state transactionally to prevent close-vs-post races.

## Travel & Malaysian Compliance Guardrails

1. **Independent Lifecycle States:** Maintain separate statuses for booking, customer payment, ticket issuance, service fulfilment, supplier settlement, accounting recognition, refund, reconciliation, and e-Invoice submission.
2. **Liability vs Revenue:** Customer advances, unfulfilled OTA captures, B2B wallet top-ups, and refundable security deposits are liabilities — NEVER earned revenue. Airline deposits are assets — NEVER expenses.
3. **Principal vs Agent & Gross Booking Value (GBV):** Keep GBV distinct from statutory recognised revenue. Never double-count pass-through fares or BSP vs ticket liabilities.
4. **No Hardcoded Statutory Rules:** Never hardcode SST rates, EPF/SOCSO/EIS/PCB/HRD Corp tables, MPERS/MFRS elections, or MyInvois reliefs. Store effective-dated rules subject to qualified Malaysian accountant/tax adviser approval.
