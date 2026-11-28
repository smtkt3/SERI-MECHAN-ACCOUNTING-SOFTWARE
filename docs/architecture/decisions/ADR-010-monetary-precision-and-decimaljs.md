# ADR-010: Monetary Precision, Decimal.js, PostgreSQL NUMERIC and String API Contracts

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

JavaScript `number` uses IEEE-754 double-precision floating point (`0.1 + 0.2 === 0.30000000000000004`), which introduces silent rounding drift, unbalanced trial balances, and audit failures across millions of multi-currency transactions.

## Decision

1. **Application Calculations:** Use **`Decimal.js`** (`decimal.js@10.6.0` verified) encapsulated inside a dedicated `packages/financial-math` package (implemented in Phase 02), always constructed from exact decimal strings (`new Decimal("1234.56")`). Never use JS `number`, `parseFloat`, or `Number()` for authoritative money or rates.
2. **Database Storage:** Use PostgreSQL **`NUMERIC(p, s)`** with explicit scale per quantity type (`NUMERIC(20,4)` for money, `NUMERIC(20,10)` for FX rates, `NUMERIC(10,6)` for tax/interest/discount rates, `NUMERIC(20,6)` for unit prices, `NUMERIC(18,6)` for quantities).
3. **API Contracts:** Represent all authoritative monetary values and rates as **validated exact decimal strings** (`MonetaryAmountStringSchema` in `@erp/contracts`), rejecting unquoted numeric JSON values for financial mutations.
4. **Rounding Governance:** Never round intermediate multiplications prematurely; apply rounding exclusively at approved accounting/settlement boundaries using currency minor units and the accountant-approved rounding mode (`docs/accounting/accounting-invariants-and-policies.md`).

## Consequences

- **Positive:** Bit-exact monetary preservation from browser -> Fastify -> NestJS -> Decimal.js -> Prisma/pg -> PostgreSQL `NUMERIC` -> financial reports; eliminates float drift permanently.
- **Trade-offs:** Slight serialization/ergonomics overhead compared to plain JS numbers, offset cleanly by shared Zod schemas and typed `Money` value objects.
