# Super Admin HTTP rehearsal

Use this on a dedicated test host with local Docker, Node.js 24 and pnpm installed. Build `@erp/api`, its dependencies and the Prisma client from the same checkout first. Make the existing Testcontainers PostgreSQL 17 and cleanup images available on the host. Never pass a database URL, external Auth settings or remote Docker context. This runner uses the existing ADR-043 synthetic fixture, a new disposable PostgreSQL cluster, an ephemeral loopback HTTP port and a synthetic signing key. It leaves the installed sites on 4866, 4867 and 4868 alone.

## Standalone

Use a fresh isolated checkout on Linux. Install the pinned dependencies and build the API and its workspace dependencies from the repository root. Use a local Docker engine. Leave database, Docker destination, hosted mail, workspace profile and Supabase overrides unset. Bring up only disposable test services.

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter='@erp/api...'
pnpm exec vitest run --config tests/performance/admin-vitest.config.ts
```

The default uses the local API build. When testing a separate compiled build of this same repository, set `SM_SCALE_DIST` to that local directory and set `NODE_PATH` to the absolute path of `apps/api/node_modules`. Keep package builds synchronized.

## Coordinate with the subscriber load

On the same isolated Linux test host, export a new random `SM_ADMIN_GATE` UUID in the admin runner. Wait until the fixture creates `$TMPDIR/sm-admin-$SM_ADMIN_GATE/ready`. The default Linux temporary directory is `/tmp`. The coordinating process writes the **same future Unix timestamp in milliseconds** that it passes to k6, within four minutes of the ready signal. For example, with a shared temporary directory

```sh
export SM_ADMIN_GATE="$(node -p "require('node:crypto').randomUUID()")"
pnpm exec vitest run --config tests/performance/admin-vitest.config.ts &
owner=$!
gate="${TMPDIR:-/tmp}/sm-admin-$SM_ADMIN_GATE"
until [ -f "$gate/ready" ]; do
  kill -0 "$owner" 2>/dev/null || { wait "$owner"; exit 1; }
  sleep 1
done
# Coordinate this timestamp with the financial load generator.
start="$(node -p 'Date.now()+15000')"
printf '%s\n' "$start" > "$gate/start"
wait "$owner"
```

On separate hosts use a local coordinator on each. Keep clocks synchronized. The timestamp is a scheduling aid. Verify actual overlap with the recorded admin start and finish times and k6 batch times before making any concurrency claim.

## Interpretation

Ten waves exercise one verified owner with four concurrent subscription requests per wave, spanning usage, directory, subscriptions and overview. Both an MY and a BD business are created through the HTTP API. Delivery is intercepted inside the synthetic fixture and never sends mail. An AAL1 check and both subscriber identities must receive HTTP 403. The operator setup must remain unchanged through the measured reads. Any failed read, missing edition, failed denial or p95 above 300 ms fails the gate.

This measures the Super Admin backend through NestJS, permission checks and the database. It excludes the Next.js UI, production sign-in and hosted delivery. One owner making four requests counts as one user. When running alongside 1,000 accounting users, report the additional owner separately.

The full p95 includes the first four concurrent requests. Subsequent p95 is diagnostic only. After the load, the same disposable fixture uses a separate runtime connection to record pool acquisition, ten warm `SELECT 1` round trips, and one tenant-scoped read for each view. `serverMs` measures the console function using the PostgreSQL clock and `clientMs` measures that same query including driver, transport, scheduling and result decoding. `transactionMs` includes context setup, the edition check and commit. On Windows each new relay session spawns a local Docker process. The round-trip residual includes relay overhead along with other client-side costs. It is not an isolated relay measurement or an adjustment to the HTTP gate. Use published local transport on Linux for deployment comparisons.

On systems with PostgreSQL JIT enabled, the profiler repeats the warm overview using default, off, off and default settings. Only the two extra diagnostic transactions run `SET LOCAL jit=off`. The HTTP sample always retains the application's own settings.

The Windows fixture can add a direct mapped-port identity probe with `ERP_TEST_POSTGRES_TRANSPORT_EVIDENCE=1` while continuing to use its normal verified relay. After confirming Docker Desktop mapped ports work in isolation, use `ERP_TEST_POSTGRES_TRANSPORT=published` to compare direct transport. A mapped-port failure is a setup failure. No thresholds are relaxed.
