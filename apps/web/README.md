# Seri Mechan Accounting workspace

Run from the repository root with Node 24, pnpm and local Docker.

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @erp/web demo
```

Open [the local workspace](http://127.0.0.1:3417/sign-in). The fixture uses four synthetic accounts named `preparer`, `checker`, `executor` and `reader` at `workspace.example.invalid`. Each uses the fixture password `Local-accounting-demo-only!`. The local authenticator challenge accepts `417825`. These values belong only to the loopback fixture. The Phase 06 contract lets the checker nominate the preparer or themselves. The additional executor identity exercises the denial for a generally authorised poster who was not nominated.

The starter binds Next.js, NestJS and the simulated Auth service to IPv4 loopback. It creates a disposable PostgreSQL 17 container, runs the actual migration history as the restricted migrator, and connects NestJS as the restricted runtime. It rejects inherited ERP database, hosted Supabase and external Docker destination overrides. Stop it with Ctrl+C.

The default web port is 3417. Set `ERP_DEMO_PORT` to an unused port to change it. The browser fixture uses the selected port plus one for loopback test controls when enabled. Open the address printed by the runner, then use `/sign-in`.

Run the browser suite after the build.

```powershell
pnpm --filter @erp/web exec playwright install chromium
pnpm --filter @erp/web test:e2e
```

Playwright retains only explicitly captured synthetic screenshots in `apps/web/test-results`. Tracing and video are disabled. [Session and BFF architecture](../../docs/architecture/decisions/ADR-025-web-session-and-api-transport.md)
