# Subscriber API, database and deployment review

See the [subsequent local workflow rehearsal](multi-country-workflow-rehearsal.md) for stages 04–06 and local readiness checks.

Reviewed 15 December 2026 for stages 01–03. The target is Super Admin, Malaysia and Bangladesh with a shared private API codebase. Current authorisation covers local implementation, disposable rehearsals and Cloudflare preparation. This review does not authorise live migration, country activation, spending or a public deployment.

## Installation boundaries

| Site                  | Current boundary                                                                                              | Hosting target                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| HQ on 4866            | Existing independent installation, original credentials and financial settings                                | Separate migration decision                          |
| Super Admin on 4867   | May administer live subscribers through the local console, depending on the installation profile              | admin.smaccounting.com with operator-only access     |
| Malaysian subscribers | Dedicated subscriber service, with loopback 54877 in the local Supabase profile                               | my.smaccounting.com                                  |
| Bangladesh on 4868    | Isolated development company, separate local Auth and ERP, synthetic screen data, financial commands disabled | bd.smaccounting.com after a separate country release |

The earlier Cloudflare staging directory describes a Tunnel to an external Docker host. The new [Containers profile](../../infrastructure/deployment/cloudflare-containers/) prepares a private Malaysian staging target. Cloudflare dashboard access alone does not enable Containers. Confirm the account, available plan and domain before any upload. Preserve existing origins, deployments and recovery callbacks until replacement tests pass.

## API and database findings

1. Subscription provisioning previously implied Malaysia from the application flow. Migration `20261215050000_company_editions` records an explicit binding under the legal company. The migration reads only the subscriber population for backfill and fails the transaction on conflicting settings. Independent companies remain unbound. Runtime can read the matching company or active branch, with a verified actor, and cannot write this table. Country, base currency and timezone cannot silently diverge.
2. Authentication remains with Supabase. The existing NestJS guards resolve membership before using the company and actor inside a scoped database transaction. The existing policy query fetches the country binding in the same round trip. Company-scoped `GET /api/v1/me/permissions` reports `companyLocale` with edition, base currency and timezone. Existing standalone and unscoped responses omit it. No client header or host selects the company or its edition.
3. Subscription requests still allow only Malaysia. MY deployments require an MY/MYR/Kuala Lumpur binding for company and branch operations. Operator and tenant discovery use their existing separate permissions. The BD API additionally requires the dedicated local installation and verified company. Only named authenticated GET routes for membership, grants, lookups, masters and test reports are allowed. The six original permissions remain unchanged. UI fixtures cannot be used as an authorisation source.
4. Staging must apply all migrations using the restricted migrator **before** deploying the new API. A successful connectivity probe alone cannot certify that company bindings exist. Perform a scoped login and verify `companyLocale`, a mismatched-scope denial and representative reports before exposing traffic. Back up and restore the dedicated database in isolation first. Retain the previous application image and check migration compatibility with it. Do not drop the binding table or rewrite posted records during rollback.
5. The subscriber launcher, invitation sender and account recovery still have profile-specific origin checks. Keep them closed until each public origin, sender and reset callback is independently approved and tested. Before enabling a second edition, add edition-aware invitations, subscription dates, operator reports, billing terms and owner recovery. Preserve price and effective dates for existing subscribers. Avoid global replacement of currency or timezone strings.

## Shared-session deployment review under ADR-025

The default remains the existing single-process profile. The isolated replica rehearsal uses a shared Redis primary, an origin-specific namespace, encrypted provider tokens, fixed expiry and per-handle refresh coordination. Keep only the opaque cookie in the browser. Use a dedicated key and Redis credentials for each environment. No fallback to process memory is permitted when a shared store is configured. Require verified TLS for remote Redis. Keep queue credentials separate.

Before a live switch, repeat sign-in, refresh, logout, MFA, password recovery, interrupted refresh and restart tests with two independently scheduled containers. Test Redis failover, session invalidation on rollback, peak usage and provider rate limits. Existing in-memory sessions cannot be transferred automatically. Plan explicit reauthentication on cutover. See [session verification](../security/shared-web-sessions.md).

## Local verification on 15 December 2026

- The 169 focused tests passed across five groups. Architecture, contracts and Bangladesh UI covered 94 tests, API edition and invitation handling 15, Cloudflare preparation 47, disposable PostgreSQL 5 and isolated Redis 8. The Redis tests passed again after the final client change. Root, API and web type checks and targeted lint passed.
- The Bangladesh browser rehearsal signed in, checked 65 navigation links, exercised the receipt register, ticket rows, a direct voucher, refunds and both comparison screens. The scoped database check returned zero journals, documents, catalog entries and counterparties. These counts describe the local BD test company only.
- The local HQ HTTPS sign-in and redirect, Super Admin entry page and Bangladesh sign-in responded on their existing ports. The rehearsal did not write to HQ or exercise live subscriptions.
- The Linux staging image ran as a non-root user. With networking disabled, the API returned 200 for liveness and 503 for readiness. The web port stayed closed. The image predates the final Redis script caching change. Rebuild both layers from the reviewed revision before staging. No Cloudflare route, billing change or remote migration was made.

## Remaining gates

- Obtain a dedicated staging database and identity project, isolated Redis, Cloudflare Access for approved testers and a tested backup restore. Validate the container start path, private networking, request size limits, cold starts and rollback under load. Verify durable processing of outstanding worker jobs through sleep and restart. The staging web image alone does not run the BullMQ worker.
- Rehearse Super Admin through subscription, invitation, sign-in, expiry, suspension, reactivation and recovery using synthetic tenants. Keep the live subscriber console out of rehearsal. Establish access controls and data location requirements before onboarding either country to a new environment.
- Replace display-only BD localization and fixtures in a separate non-production integration profile. Retain the isolated UI test profile. Validate every enabled workflow against the common API and the financial engine before enabling posting. Reconcile split payments, partial and full refunds, due lists and branch reports against the ledger.
- Keep country tax rules, opening balances, posting policies and external submissions subject to separate professional review. Enabling BD subscriptions or production posting requires a new release decision superseding the scope restrictions in ADR-041 and ADR-042.

## References

[Hosting](decisions/ADR-023-infrastructure-scalability.md) · [Web sessions](decisions/ADR-025-web-session-and-api-transport.md) · [Subscription operations](decisions/ADR-041-subscriber-operations.md) · [Bangladesh local workspace](decisions/ADR-042-bangladesh-local-workspace.md) · [Database boundaries](module-boundaries.md)
