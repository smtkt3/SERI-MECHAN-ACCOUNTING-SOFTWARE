# ADR-016: Transactional Outbox Pattern for Reliable Domain Events

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Financial transactions frequently require asynchronous follow-on actions (queuing a MyInvois e-Invoice submission, dispatching a notification, refreshing a reporting snapshot, or propagating an integration event). Publishing directly to Redis/BullMQ after a PostgreSQL `COMMIT` creates a classic dual-write hazard: if the process crashes or Redis is unreachable after DB commit, the event is permanently lost; if published before commit and DB rolls back, phantom downstream side effects execute.

## Decision

1. Implement the **Transactional Outbox** pattern (`outbox_events` table in PostgreSQL, Phase 02) so business mutations, GL postings, and integration events commit inside the **exact same PostgreSQL ACID transaction**.
2. Standardise the outbox event envelope in `@erp/contracts` (`eventId`, `tenantId`, `companyId`, `eventType`, `schemaVersion`, `occurredAt`, `sourceModule`, `sourceId`, `correlationId`, `payloadHash`, `payload`).
3. Relay pending outbox events asynchronously from `apps/worker` using `SELECT ... FOR UPDATE SKIP LOCKED` into BullMQ queues, marking events delivered with delivery-attempt tracking and dead-letter visibility.
4. Require **all consumers to be strictly idempotent** (at-least-once delivery semantics), deduplicating by `eventId`.

## Consequences

- **Positive:** Eliminates dual-write inconsistencies between PostgreSQL ledger commits and Redis/BullMQ jobs; survives Redis outages without losing financial workflow events.
- **Trade-offs:** Adds minor relay latency (milliseconds to seconds) for asynchronous side effects and requires periodic archival/pruning of processed outbox rows.
