# ADR-011: Central Double-Entry Accounting Engine and Immutable General Ledger

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

In a travel accounting ERP, financial entries originate from 20+ operational workflows (B2B wallets, Flyseri B2C captures, ticket issues/exchanges/refunds, BSP billing, ADMs/ACMs, AR/AP, cashier shifts, payroll, assets, leases, tax). Allowing individual modules to write ledger rows directly causes unbalanced entries, duplicated airline liabilities, period-lock bypasses, and unreconcilable subledgers.

## Decision

1. Route **every** GL posting across the entire ERP through one **Central Accounting Engine** (Module 07 + `packages/accounting-engine`, scheduled for Phase 05 under the approved roadmap).
2. Enforce all posting invariants inside one atomic PostgreSQL transaction:
   - `SUM(base_debit) === SUM(base_credit)` and positive total.
   - Transactional lock/check on open `accounting_periods` row.
   - Active, postable, company-owned accounts; control-account subledger discipline.
   - Idempotency key uniqueness (`company_id + source_module + source_event_id`).
   - Approval/SoD verification where required.
   - Atomic write of `journal_headers`, `journal_lines`, `financial_audit_events`, and `outbox_events`.
3. Enforce **immutability** of posted journals: no silent updates or deletes; corrections occur strictly via linked reversal journals, adjustment journals, credit notes, or debit notes.
4. Maintain derived `gl_period_balances` strictly as rebuildable projections from immutable `journal_lines` — never permit direct manual balance edits.

## Consequences

- **Positive:** Guarantees trial-balance integrity at all times, provides a single auditable source of truth for Malaysian statutory audits, and simplifies multi-module posting governance.
- **Trade-offs:** All operational modules must translate domain events into versioned posting commands rather than mutating GL tables directly.
