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

## Ticket sale and receipt demonstration

**Dashboard** is the first company page. Expand **Master Entry** to add an agent, route or source. Route Info records a sector, which fills automatically when you select that route on a new ticket sale. Source and agent records saved for the selected company appear in their respective ticket fields.

Select the synthetic company and open **Ticketing → New ticket sale** as the preparer. Choose **Meridian Travel Agency (Synthetic)** as the billed customer and **Orbit Ticket Supply (Synthetic)** as the supplier. The alternate direct customer has its own debtor record. Use the company currency MYR, the supplier-credit arrangement, and explicit supplier-document tax. Enter two issued-ticket rows with distinct ticket numbers, MYR 600 selling each and MYR 500 supplier cost each. For a synthetic source that states zero tax, enter `0` in the supplier tax field. Save, check and submit the draft.

Use another browser profile or private window for the checker. Open the submitted document, elevate with the local authenticator, check it and approve with the preparer nominated. Return to the preparer's session, elevate and finalise. Open **Receipt voucher** from the posted sale. Record MYR 400 cash and MYR 300 bank, choose the respective synthetic accounts, and allocate MYR 700 to the sale. Submit, approve and finalise with the same independent workflow. The sale shows MYR 500 remaining. A later MYR 500 bank voucher settles it.

Open **Ticketing dashboard**, select the matching as-of date and activity range, and compare Before Payables and After Payables. Open a ranked party for its statement. A default demo starts with empty posted balances. The browser acceptance test establishes the MYR 10,000 cash/bank, MYR 3,000 receivables and MYR 4,000 payables starting example through a posted bank funding journal, an earlier sale, and its first receipt.

## Browser verification

Run the browser suite after the build.

```powershell
pnpm --filter @erp/web exec playwright install chromium
pnpm --filter @erp/web test:e2e
```

Playwright retains only explicitly captured synthetic screenshots in `apps/web/test-results`. Tracing and video are disabled. [Session and BFF architecture](../../docs/architecture/decisions/ADR-025-web-session-and-api-transport.md)
