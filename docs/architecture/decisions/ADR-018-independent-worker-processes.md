# ADR-018: Independent NestJS Worker Processes and Node.js Worker Threads

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Node.js executes JavaScript on a single main event-loop thread. Marking a CPU-heavy function `async` does **not** prevent event-loop blocking. Executing large BSPlink file parsing, 50,000-row Excel/PDF report rendering, bulk reconciliation matching, or payroll batch runs inside `apps/api` would degrade interactive p95 API latency and risk health-probe failures.

## Decision

1. Deploy **`apps/worker`** as a standalone NestJS application context (`NestFactory.createApplicationContext`) running in separate container instances from `apps/api`, scaling independently based on BullMQ queue backlog.
2. Delegate heavy asynchronous workloads exclusively to `apps/worker`: BSP imports, bank statement parsing & reconciliation, payroll calculation runs, financial statement/audit-pack PDF & Excel exports, MyInvois submissions, scheduled jobs, forecasting, and bulk data imports.
3. Use **native Node.js Worker Threads** (`node:worker_threads`) inside `apps/worker` for genuinely CPU-intensive parsing/export tasks so the worker's main event loop stays responsive for BullMQ lock renewals and graceful SIGTERM shutdowns.
4. Configure bounded PostgreSQL connection pools per worker replica so background batches cannot saturate Supabase connection limits reserved for `apps/api`.

## Consequences

- **Positive:** Predictable interactive API latency under heavy month-end closing and BSP import workloads; independent horizontal scaling of HTTP vs batch compute; graceful crash isolation.
- **Trade-offs:** Slightly higher operational surface (two container services instead of one), easily managed in Railway / Docker Compose from a single monorepo.
