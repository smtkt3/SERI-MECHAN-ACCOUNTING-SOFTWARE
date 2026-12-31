# Malaysia, Bangladesh and Super Admin capacity test

## Purpose

Run real split vouchers through the API and the accounting engine, with concurrent authenticated activity from a synthetic Super Admin. This is a test of the backend. It cannot certify browser sign-in, end-to-end web latency, hosted subscription enforcement, remote database latency or a production deployment.

## Dedicated runner

Use an idle isolated Linux host, a clean checkout of the exact version to test including the new test files, a local Docker engine, Node 24.18.0 and pnpm 12.21.0. This particular profile uses 16 addressable CPUs starting at 0, and a 32 GiB class machine. These are benchmark settings only. Use a private host with Docker port publishing restricted to loopback. Testcontainers creates a disposable admin database on a dynamic port. Keep the machine isolated from business data. Do not copy environment files, database URLs, application credentials or browser sessions. No SSH setup, paid resources, DNS changes or deployment are performed.

Run from the root on that machine. Build both the host workspace and the container from the same source. Ensure Testcontainers' cleanup image is available. The runner records the Docker image IDs, host CPU and memory, Node version and lockfile digest. Save the exact source revision with the evidence.

```sh
set -eu
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter='@erp/api...'
docker build -f infrastructure/docker/api.Dockerfile -t sm-scale-api:rehearsal .
docker pull postgres:17.12-alpine
docker pull postgres:17-alpine
docker pull grafana/k6:1.4.2
node tests/performance/dedicated-rehearsal.mjs --check
node tests/performance/dedicated-rehearsal.mjs > capacity.log
```

The preflight rejects a remote Docker endpoint, existing containers, destination overrides and an undersized machine. It does not stop existing services. On a nonzero exit retain the log and treat the test as failed. The commands do not provision a host. Use a fresh machine or ensure the previous disposable fixtures have exited before repeating.

| Workload         | Malaysia CPUs | Bangladesh CPUs |
| ---------------- | ------------- | --------------- |
| PostgreSQL       | 0–3           | 4–7             |
| Two API replicas | 8–9           | 10–11           |
| k6 generator     | 12            | 13              |

The accounting processes and generators are pinned to disjoint CPU sets on a single host. The OS, coordinator, Super Admin and its separate PostgreSQL fixture use the host scheduler. This does not simulate three independent regions. Each accounting database has a 40-connection limit, a 512 MiB container limit, temporary data storage and JIT disabled. Each replica has four connections, two permission slots and two posting slots. One agency goes to one replica. Auth and accounting checks still execute on each request.

## What the runner does

1. Create a new network-disabled PostgreSQL 17.12 cluster per edition, run the migration history under the migrator and install only synthetic fixture data. Check the starting zero journals, lines, authorizations and tickets. The fresh path never inspects or copies an existing database. Use the dedicated entry point above to select this mode.
2. Use the real API with temporary signed test identities and a local issuer. Each edition has 250 synthetic agencies, 5,000 staff profiles and 500 active test identities. One agency has 13 active users. All posts use unique operation IDs. k6 batches up to 20 users per worker, with 25 workers per edition. The disposable API uses a high per-IP budget because the generators share a loopback address. The installed sites and their settings are independent.
3. Warm up with 25 vouchers per edition. Launch a timed wave of 500 posts per edition, followed by scoped permission reads. Launch another wave of 25 posts and 475 reads per edition. In each stage attempt one request for a different tenant per edition. Require HTTP 403. No posting is retried on a timeout.
4. Before each large wave, start a fresh [Super Admin fixture](admin-load.md) with two synthetic agencies, one owner and four parallel dashboard views over ten rounds. No mail leaves the test. A temporary directory identified by a fresh UUID coordinates both k6 jobs and the admin process. All three aim for the same future timestamp. Require actual overlap, 40 successful reads, three correct denials, unchanged subscription summaries, cleanup and successful exit. The owner is additional to the 1,000 accounting identities.
5. Count request intervals recorded by the four API processes using a common host clock. End and start on the same millisecond count as a handoff. Separate client dispatch overlap from actual simultaneous HTTP requests. Neither proves 1,000 open database transactions. Exclude subsequent permission probes and denial probes from the peak.
6. Reconstruct expected vouchers independently with exact values in PostgreSQL. Check agency, operator, accounts, currency, payment versus receipt direction, debits, credits, numbering, posting authorization, full audit trail and transactional outbox. A completed run requires 550 journals and 1,650 lines per edition including warm-up. Any unconfirmed outcome still requires checking the ledger even when the client timed out. Review the per-stage reconciliation before attributing a missing request to rate limits.
7. Require all requests to succeed, HTTP p95 at most 1,000 ms for posting and 300 ms for reads including Super Admin, a dispatch window of at most one second and all 1,000 primary requests recorded in flight together. Verify cleanup on a failed run too. No manual deletion of other Docker resources is needed.

## Local diagnostics

For a workstation with the existing Windows rehearsal image and compatible compiled packages, the following explicit mode uses disposable clusters without CPU pinning. The staged API and database must be built from the same checkout. The Windows admin fixture supports the verified published transport described in the admin guide.

```sh
node tests/performance/local-money-load.mjs --scale --fresh --peak --mixed --with-admin
```

The optional `--reuse-plans` switch compares PostgreSQL generic query plans inside these disposable accounting clusters only. It does not change any installed PostgreSQL server, staff permissions or transaction deadlines. Compare under identical hardware and background activity before considering any rollout. The older `scale-report.mjs` reads a different historic log format. Use the emitted stage records and the reconciliation records for this run.

## Windows desktop follow-up

On the local 12-CPU Docker Desktop host, add `--desktop` to the combined command. This profile requires fresh disposable clusters. It assigns alternating logical CPUs to each country, with separate sets for PostgreSQL and the APIs. Each k6 generator shares one CPU with its own country's API replicas. It uses four PostgreSQL sessions per replica. It models memory-backed test storage with a random page cost of 1.1 and a 256 MiB planner cache estimate. It vacuums and analyzes the synthetic fixture, then analyzes again after warm-up. None of these parameters are applied to an installed database.

For the desktop peak and mixed waves the isolated issuer waits for 25 prepared k6 workers per edition before the coordinator schedules a common start with Super Admin. Each worker sends unauthenticated loopback liveness requests to establish connections before the measured wave. Missing, failed or late probes fail the gate. The measured requests still verify identity, company access and ledger effects. No retry is performed. The desktop profile is different from the dedicated Linux profile.

```sh
node tests/performance/local-money-load.mjs --scale --fresh --peak --mixed --with-admin --desktop
```

Add `--profile` for aggregate transaction service and queue wait times, PostgreSQL function timings and sequential scan counts. Only admitted jobs contribute elapsed times. Rejections are separate counters. The probes have overhead. Use `--tuned` without `--desktop` only to reproduce the seven-connection comparison with the memory-backed planner settings and without CPU pinning. The [follow-up evidence](queue-rehearsal.md) explains results and exclusions.
