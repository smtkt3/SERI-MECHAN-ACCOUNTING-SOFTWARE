# Testing, Performance & Background Worker Architecture Strategy

---

## 1. Enterprise Testing Pyramid

Financial accuracy CANNOT be verified with mocked databases alone. The ERP enforces a 7-layer verification architecture:

| Test Layer                                          | Tooling                                                | Scope                                                                                                                                           | Target Phase                                 |
| --------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **1. Static & Type Safety**                         | TypeScript 6.0 strict, ESLint 10, Prettier             | Zero `any`, zero implicit nulls, lint/format parity                                                                                             | Phase 01 (Active)                            |
| **2. Architecture Boundary Tests**                  | Vitest (`tests/architecture/`)                         | Enforces monorepo package DAG, zero circular deps, Clean Architecture domain purity (no NestJS/Prisma in `domain/`), Fastify-only adapter check | Phase 01 (Active)                            |
| **3. Unit & Domain Invariant Tests**                | Vitest (`apps/*/tests`, `packages/*/tests`)            | Env validation, Problem Details, money string schemas, redaction, Decimal.js invariants (Phase 02+), state machines                             | Phase 01 (Active) -> Expanded Phase 02+      |
| **4. API Smoke & Contract Tests**                   | Vitest + Fastify `.inject()`                           | Real NestJS+Fastify bootstrap, headers, CORS, correlation IDs, Problem Details, versioning, OpenAPI JSON, liveness & readiness honesty          | Phase 01 (Active)                            |
| **5. Real PostgreSQL Integration & Security Tests** | Vitest + Testcontainers (`@testcontainers/postgresql`) | Real PostgreSQL transactions, constraints, RLS cross-tenant isolation, `SET LOCAL` pooling safety, period-lock & wallet concurrency races       | Phase 01 (Harness) -> Phase 02+ (Full Suite) |
| **6. E2E Accounting Workflows**                     | Playwright                                             | Full web + API accountant close, B2B wallet, BSP match, auditor workspace flows                                                                 | Phase 03+                                    |
| **7. Performance & Stress Benchmarks**              | k6                                                     | Measured p95/p99 latency, 1M -> 10M+ synthetic records, 1,000 simulated concurrent users                                                        | Phase 04 & 07                                |

---

## 2. Mandatory Future Financial Integrity Test Matrix (Phase 02–06)

Every financial release MUST pass automated real-PostgreSQL tests proving:

1. **Unbalanced Journal Rejection:** Attempting to post `SUM(debit) != SUM(credit)` fails atomically at both application and DB boundaries with zero orphaned lines.
2. **Posted Journal Immutability:** `UPDATE` or `DELETE` against a posted journal header/line is rejected; corrections produce linked reversal entries.
3. **Duplicate Posting Rejection:** Replaying the same `idempotency_key` or `(source_module, source_event_id)` returns the existing outcome without double-posting.
4. **Concurrent Agent Wallet Expenditure:** Two simultaneous orders spending the same remaining wallet balance serialize via row lock (`SELECT ... FOR UPDATE`); strictly one succeeds, zero negative balances occur.
5. **Concurrent Credit Limit Utilisation:** Parallel bookings against an agent's credit limit never exceed approved limit + active override.
6. **Cross-Tenant & Cross-Company Isolation:** Authenticated Tenant A user attempting to read, mutate, delete, download documents, or aggregate reports for Tenant B (or unauthorised Company B) receives `403`/`404` and zero rows under PostgreSQL RLS.
7. **Posting Into Closed Period & Close-vs-Post Race:** Concurrent journal posting against a period undergoing hard-lock either commits cleanly before lock or aborts with period-locked error — never posts into a closed period.
8. **Transaction Rollback & Crash Recovery:** Induced failure after ledger insert before outbox commit rolls back both; crash after commit leaves outbox event deliverable cleanly.
9. **Duplicate External Webhooks & Imports:** Re-importing identical BSPlink/bank files (SHA-256) or replaying Flyseri/payment-gateway webhooks produces zero duplicate liabilities or double revenue.
10. **Payment-Success / Ticket-Failure Separation:** Captured B2C payment where airline issuance fails retains balance strictly in Customer Advance liability (never revenue).
11. **Exchange Rate Precision & Rounding Residuals:** Multi-line foreign-currency journal conversion preserves exact Decimal precision and balances in MYR without silent cent drift.
12. **Refund Over-Allocation Prevention:** Refund requests exceeding original refundable amount or duplicated concurrently are rejected.
13. **BullMQ Retry & Idempotent Worker Execution:** Worker crash mid-job retries cleanly without duplicate email/MyInvois/ledger side effects.
14. **Database Connection Interruption:** Readiness probe transitions immediately to `503 not_ready` when PostgreSQL drops, and recovers automatically without leaking tenant context.
15. **Payroll Effective-Date Isolation:** Introducing a new EPF/SOCSO/PCB rule effective date never alters prior approved historical payroll runs.

---

## 3. Proposed Performance Targets & Benchmark Preconditions

> **Honesty Rule:** The figures below are **proposed engineering acceptance targets** (from Mandate Section 17 & Blueprint V2 p. 64), **NOT** achieved results. Never claim NestJS or PostgreSQL meets any target until executed and recorded under reproducible k6 benchmarks.

| Metric                                | Proposed Target                       | Scope                                                  |
| ------------------------------------- | ------------------------------------- | ------------------------------------------------------ |
| Standard indexed API read             | `p95 <= 300 ms`                       | Server duration under defined concurrency              |
| Indexed transaction search            | `p95 <= 500 ms`                       | Server duration with composite indexes                 |
| Standard double-entry journal posting | `p95 <= 1,000 ms`                     | Full ACID TX + balance check + audit + outbox          |
| Standard entity Trial Balance / P&L   | `p95 <= 3,000 ms`                     | Defined entity dataset; large exports async            |
| Initial synthetic scale benchmark     | `>= 1,000,000` financial transactions | Measured DB size + index plans                         |
| Enterprise stretch scale benchmark    | `>= 10,000,000` financial records     | Partitioning/read-replica evaluated only if needed     |
| Concurrent user simulation            | Up to `1,000` virtual users           | Documented read/write/posting mix                      |
| Future production availability        | `99.95%`                              | Subject to hosting tier & Multi-AZ/PITR infrastructure |

**Mandatory Benchmark Preconditions:** Before publishing any benchmark, record exact CPU/RAM specs, PostgreSQL compute tier & pool size, row counts per table, network latency, read/write ratio, concurrency profile, and monitor Node.js event-loop delay, RSS heap, PG connection saturation, slow query plans, queue lag, and error rates.

---

## 4. Redis, BullMQ & Independent Worker Architecture

- **No Paid Redis Required in Phase 01:** `apps/worker` boots cleanly without Redis configured (logging `worker.redis.unconfigured` and running in standby/contract-verified mode). Local development uses optional Docker Compose Redis (`redis:7-alpine`).
- **Authoritative Boundary:** Redis is **strictly non-authoritative** (job queues, rate-limit counters, ephemeral cache with freshness timestamps). All authoritative workflow state and financial balances live in PostgreSQL.
- **Transactional Outbox Flow:**
  1. `apps/api` commits business state + `outbox_events` row in one PostgreSQL transaction.
  2. `apps/worker` outbox relay claims pending rows (`FOR UPDATE SKIP LOCKED`) and enqueues idempotent BullMQ jobs keyed by `eventId`.
  3. Dedicated BullMQ workers process heavy workloads with exponential backoff, bounded concurrency, and dead-letter retention:
     - `bsp-imports` (large BSPlink parsing + 3-way match)
     - `bank-reconciliation` (bulk CSV/statement matching)
     - `financial-reports` (large PDF/Excel/Year-End Audit Pack generation)
     - `einvoice-submissions` (LHDN MyInvois submit + validation polling)
     - `payroll-runs` (batch statutory calculation & payslip generation)
     - `outbox-dispatch` & `notifications`
  4. CPU-intensive parsing/PDF/Excel generation runs inside **Node.js Worker Threads** so the worker process event loop remains responsive to Redis heartbeats and lock renewals (preventing false BullMQ stalled-job timeouts).
