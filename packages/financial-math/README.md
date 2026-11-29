# `@erp/financial-math` — Exact Decimal & Financial Mathematics Foundation

Authoritative, isolated `decimal.js` (`10.6.0`) utilities implementing ADR-010 and Phase 04 Section 13:

- **Isolated Decimal Constructor:** Uses an isolated `Decimal.clone` with 80 significant digits so global `Decimal.set(...)` mutations in unrelated dependencies can NEVER silently degrade financial precision or rounding.
- **Zero Floating-Point Input:** Rejects JavaScript `number` values, scientific notation (`1e5`), negative zero (`-0`, `-0.00`), excess integer digits (overflow), and excess fractional digits (never relies on PostgreSQL silently rounding over-precise inputs).
- **Exact PostgreSQL `NUMERIC(p,s)` Alignment:** `MONEY (20,4)`, `UNIT_PRICE (20,6)`, `EXCHANGE_RATE (20,10)`, `QUANTITY (18,6)`, `RATE_FRACTION (10,6)`.
- **Configurable Rounding & Currency Minor Units:** Supports `half_up` (`ROUND_HALF_UP`) and `half_even` (`ROUND_HALF_EVEN`) across 0-, 2-, 3-, and 4-decimal ISO 4217 currencies.
- **Full Double-Entry Posting Engine:** Reserved for Phase 05 (`@erp/accounting-engine`).
