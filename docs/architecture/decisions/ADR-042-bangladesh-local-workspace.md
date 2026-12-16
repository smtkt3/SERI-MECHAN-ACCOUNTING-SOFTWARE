# ADR-042 — Bangladesh local workspace

The owner approved a local Bangladesh edition on 15 December 2026. Keep Malaysia, the console and hosted subscriptions unchanged. The planned accounting hosts are my.smaccounting.com and bd.smaccounting.com. DNS, public routing and customer activation are deferred.

Run a separate Next.js App Router entry on loopback port 4868. Use the shared private NestJS API, contracts, authentication, migration history and accounting engine. Development uses an isolated instance of that API with local Supabase Auth and PostgreSQL. Never use a Malaysian workspace, a client-supplied scope, currency alone or a host header to select a company. Bind the local development company on the server and require a verified user membership on each operation.

Only non-posting workflows are in scope. Use BDT, Dhaka business dates and exact decimal strings. No production subscription, tax policy, opening balances, ledger writes or Malaysian statutory features are enabled. ADR-041's release gate remains in effect.
