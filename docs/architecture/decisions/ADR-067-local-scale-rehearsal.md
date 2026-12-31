# ADR-067 · Local scale rehearsal

Proposed for the isolated demonstration only. ADR-023 permits additional stateless API replicas. ADR-025 and ADR-044 retain a single web process per profile and opaque session handles. Multiple API processes share the existing front end and use the same verified issuer. No independent web replicas, external Redis credentials or changes to authentication in current installations.

The existing docs/security/shared-web-sessions.md rehearsal profile provides isolated Redis coordination for expiring encrypted accounting sessions, with per-session serialization, fencing, revocation on logout and no fallback to stale credentials. The owner console keeps its separate in-memory store. A fresh deployment review is required before a hosted rollout.

Limit admission before the PostgreSQL pool. Admission is transient load control only, never proof of posting. Each process has finite FIFO queues, a per-company limit and round-robin service. Distribute a company to one replica where possible. Retain database locks, identity checks, operation keys, authoritative reconciliation and the central engine. Never replay a mutation after an uncertain response.

The owner-only local performance view may display fixed-schema aggregate telemetry and synthetic benchmark evidence. Exclude customer documents, individual identifiers, credentials and SQL. No external connections or tenant access grants. Live rollout, DNS, remote migrations and subscription edits are out of scope.
