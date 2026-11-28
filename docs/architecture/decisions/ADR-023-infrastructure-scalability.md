# ADR-023: Pragmatic Container Hosting and Evidence-Driven Scaling Path

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Over-engineering Phase 01 infrastructure with Kubernetes, multi-region active-active databases, sharding, ClickHouse, or microservices consumes engineering capacity and budget before Seri Mechan Travel's measured transaction workload exists. Conversely, stateful anti-patterns (storing sessions/locks in local memory) would prevent horizontal scaling when commercial SaaS demand arrives.

## Decision

1. Package `apps/api` and `apps/worker` as **stateless, non-root Docker containers** (`infrastructure/docker/`) runnable locally via `docker-compose.yml` and deployable initially to **Railway** (or equivalent managed container platform) behind **Cloudflare** (DNS, TLS, WAF, DDoS protection, future Next.js delivery).
2. Prohibit storing authoritative financial state, sessions, or locks solely in API process memory so API and worker replicas scale horizontally out of the box.
3. Prohibit premature Kubernetes, microservices, table partitioning, read replicas, or separate analytics engines in Phase 01.
4. Gate future scaling strictly on measured telemetry & k6 benchmarks:
   - Step 1: Index tuning, set-based SQL, derived period balances, horizontal API/Worker container scaling.
   - Step 2: Vertical PostgreSQL compute scaling + read replica exclusively for asynchronous reporting snapshots (never final closing or wallet checks).
   - Step 3: Declarative PostgreSQL partitioning on high-growth ledger/audit tables (10M–100M+ rows) and optional dedicated analytical store if verified reporting bottlenecks persist.

## Consequences

- **Positive:** Lean, reliable, low-ops deployment for Seri Mechan Travel launch with zero architectural ceiling blocking future SaaS scale.
- **Trade-offs:** Initial availability (target 99.95%) depends on upgrading Railway/Supabase tiers to multi-replica + PITR/Multi-AZ before production cutover.
