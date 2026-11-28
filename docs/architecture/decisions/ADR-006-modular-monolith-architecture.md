# ADR-006: Modular Monolith Architecture with Future Extraction Readiness

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Financial accounting requires strict single-database ACID transactions across subledgers, credit reservations, general ledger journals, period locks, and audit events. Distributed microservices introduce two-phase commit complexity, eventual consistency hazards on monetary balances, operational overhead, and network latency before team or traffic scale justifies them.

## Decision

1. Build the core backend (`apps/api`) as a **Modular Monolith** containing clearly bounded business modules (31 domains documented in `docs/architecture/module-boundaries.md`).
2. Offload heavy asynchronous processing to an **independent NestJS worker process** (`apps/worker`, ADR-018) communicating via PostgreSQL Transactional Outbox and BullMQ.
3. Enforce strict module boundaries (no cross-module private imports, single posting gateway via Module 07) so high-demand modules (e.g., Travel Operations ingestion, Reconciliation, External Integrations, Financial Intelligence) can be extracted into standalone services in the future without rewriting the ERP.

## Consequences

- **Positive:** Strong ACID ledger consistency, low operational complexity, simple local debugging, fast inter-module calls, and high refactoring velocity.
- **Trade-offs:** Requires automated architecture boundary tests (`tests/architecture/`) to prevent accidental coupling into a "big ball of mud".
