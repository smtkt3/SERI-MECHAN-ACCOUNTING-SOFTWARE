# Prisma & Native SQL Canonical Transaction Standards

> **Single-Connection Atomicity Invariant:** Whenever a use case combines Prisma ORM model operations with native PostgreSQL SQL (aggregations, `SELECT ... FOR UPDATE`, ledger queries, `set_config` RLS binding), **BOTH MUST execute inside one interactive Prisma `$transaction`** via `executeUnifiedPrismaTenantTransaction`.

---

## 1. Approved Database Access Primitives (`@erp/database`)

| Export                                                                        | Location                                               | Intended Usage                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createManagedPgPool(options)`                                                | `packages/database/src/connection.ts`                  | Creates bounded `pg.Pool` with mandatory `pool.on('error')`, strict non-local TLS (`rejectUnauthorized: true`), and workload timeout policy (`DATABASE_TIMEOUT_POLICIES`)                                                                        |
| `createPrismaPgAdapter(pool)` / `createPrismaClient(pool)`                    | `packages/database/src/prisma-transaction-contract.ts` | Instantiates Prisma `7.10.1` `PrismaClient` over the managed `pg.Pool` via `@prisma/adapter-pg`                                                                                                                                                  |
| **`executeUnifiedPrismaTenantTransaction(prisma, scope, callback, options)`** | `packages/database/src/prisma-transaction-contract.ts` | **Canonical primary transaction helper** for all modules combining generated Prisma models (`tx.tenant`, `tx.company`, `tx.branch`, future models) and parameterised native SQL (`tx.$queryRaw(Prisma.sql...)`, `tx.$executeRaw(Prisma.sql...)`) |
| `withTenantTransaction(pool, scope, callback, options)`                       | `packages/database/src/tenant-context.ts`              | Pure native-SQL transaction helper (`pg.PoolClient`) for bulk/reporting/low-level native SQL jobs that do not invoke Prisma ORM models; throws `UncertainTransactionCommitError` (`commitUncertain: true`) on mid-commit failure                 |
| `assertSafeLocalDatabaseUrl(url, env, op)`                                    | `packages/database/src/connection.ts`                  | Refuses destructive/seed/fixture operations in `staging`/`production` or against any non-local host                                                                                                                                              |

---

## 2. Strict Parameterised SQL Discipline & Raw SQL Policy

1. **Preferred Construct:** Always use **Prisma tagged template `Prisma.sql`** via `tx.$queryRaw(Prisma.sql\`...\`)`and`tx.$executeRaw(Prisma.sql\`...\`)`. Prisma compiles interpolated expressions cleanly into positional PostgreSQL parameters (`$1`, `$2`, ...), preventing SQL injection completely.
   - As of Phase 02, even `executeUnifiedPrismaTenantTransaction` itself uses strictly `tx.$executeRaw(Prisma.sql\`SELECT set_config(...)\`)`— **zero`$executeRawUnsafe`**.
2. **Prohibition on `$queryRawUnsafe` / `$executeRawUnsafe`:**
   - Strictly **prohibited** for any query containing user input, dynamic identifiers, or untrusted filters.
   - Permitted **only** when static SQL cannot be expressed via `Prisma.sql` (e.g., loading a static vetted DDL/bootstrap SQL file from disk in tests) AND all dynamic values are still passed strictly as positional bind parameters (`$1`, `$2`), reviewed in code review, and covered by unit/integration tests.
3. **Prohibited Split-Connection Pattern:**
   - **NEVER** acquire a separate `pool.connect()` client or invoke `withTenantTransaction(pool, ...)` inside a `prisma.$transaction(async (tx) => ...)` block: doing so uses two distinct PostgreSQL connections, breaking ACID rollback atomicity, `SET LOCAL` tenant context visibility, and deadlock safety!

---

## 3. Verified Phase 02 Execution Contract

Verified against real PostgreSQL 17 under restricted `erp_app_runtime` (`tests/integration/phase02-database-security.integration.test.ts`):

- `tx.company.create(...)` (generating RFC 9562 UUIDv7), `tx.company.update(...)`, `tx.$executeRaw(Prisma.sql...)`, and `tx.$queryRaw(Prisma.sql...)` execute on the **identical `pg_backend_pid()`** and **identical `pg_current_xact_id()`**.
- Both Prisma ORM queries and native SQL queries see the active `SET LOCAL` tenant/company RLS context.
- A thrown error or database constraint violation rolls back **both** Prisma ORM writes and native SQL writes atomically (`0` partial rows).
- Reusing the exact same pooled physical connection (`maxConnections: 1`) immediately after commit or rollback observes empty `app.current_tenant_id` (`''`) and `0` visible protected rows.
