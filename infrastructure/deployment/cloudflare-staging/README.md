# Seri Mechan Accounting private staging on Cloudflare

Use Cloudflare Access and Tunnel for the staging hostname, one Linux Docker Compose host for the application, and a separate staging project on Supabase. This follows the existing single-process session design. The API, Next.js and Tunnel containers share a network namespace, use loopback for internal HTTP, and publish zero host ports. Cloudflare provides HTTPS at the browser edge. The tunnel routes only to Next.js.

Running Next.js on Workers or placing the current containers on a platform that sleeps or rotates instances requires a separate session and platform review. The app keeps opaque sessions in one running Node process. Every web restart requires a fresh sign-in.

## Provision the staging environment

1. Choose the staging hostname on the Cloudflare zone. Add a self-hosted Access application for that hostname with an allow policy for the named testers and the approved staging identity provider. From a clean browser confirm that an unauthorised request requires Cloudflare Access authentication.
2. Create a remotely managed Tunnel and set the staging hostname's origin service to `http://127.0.0.1:3000`. Store its token in an owner-controlled file readable by the tunnel container. Never publish port 3001 or add a public API route. Use a pinned cloudflared image with `--token-file` support. [Cloudflare Access setup](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) · [Tunnel run parameters](https://developers.cloudflare.com/tunnel/reference/run-parameters/)
3. Create a separate staging Supabase project with only synthetic company and staff data. Apply [hosted role provisioning](../../../docs/database/supabase-provisioning-runbook.md) and the checkout's complete Prisma migration history as `erp_migrator`. Use `erp_app_runtime` for the API and verify PostgreSQL TLS with the Supabase CA. Keep all ERP schemas out of the Data API. Store and test a backup in an isolated restore target. Retain the database and application release references together.
4. Set the Supabase Auth site URL to the staging origin and add exactly that origin plus `/reset-password` to its additional redirect URLs. Use SMTP that can deliver to the selected test staff mailbox, disable link rewriting for recovery mail, and turn off public self-registration. Prepare separate named test staff and MFA credentials through the normal scoped onboarding workflow. [Supabase SMTP](https://supabase.com/docs/guides/auth/auth-smtp) · [Auth redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

## Start the release

Build the API and web images from the same source and frozen lockfile using `infrastructure/docker/api.Dockerfile` and `infrastructure/docker/web.Dockerfile`. On the host, reference immutable image digests when pulling from a registry or distinct version tags when loading local images. Keep a previous verified pair available for rollback.

Set these Docker Compose variables in a host-side file outside the checkout.

| Variable                                                                     | Value                                                                                          |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ERP_STAGING_API_IMAGE`, `ERP_STAGING_WEB_IMAGE`, `ERP_STAGING_TUNNEL_IMAGE` | Pinned API, web and cloudflared image references                                               |
| `ERP_STAGING_WEB_ORIGIN`                                                     | Exact `https://` staging hostname, with no trailing slash                                      |
| `ERP_STAGING_AUTH_ORIGIN`                                                    | Separate staging Supabase HTTPS origin                                                         |
| `ERP_STAGING_AUTH_PUBLISHABLE_KEY`                                           | Staging `sb_publishable_` key                                                                  |
| `ERP_STAGING_USERNAME_DOMAIN`                                                | Domain of the testers' registered staff mailboxes, to map a bare username to its email address |
| `ERP_STAGING_API_ENV_FILE`                                                   | Absolute path to the API's private environment file                                            |
| `ERP_STAGING_DB_CA_FILE`                                                     | Absolute path to the verified staging database CA certificate                                  |
| `ERP_STAGING_TUNNEL_TOKEN_FILE`                                              | Absolute path to the private tunnel-token file                                                 |

In the API environment file, set `DATABASE_URL` to the staging runtime role's verified-TLS port-5432 connection, `DATABASE_POOL_MAX=5` and the server-only staging `SUPABASE_SERVICE_ROLE_KEY` for staff administration. The Compose file derives the issuer, JWKS endpoint and CORS origin from the same staging URLs the web app uses. Keep migration credentials on the supervised release workstation. The compose file covers synchronous accounting rehearsal. Configure a separate staging Redis and worker if the test scope includes queued imports or deliveries.

From the repository root on the host:

```sh
docker compose --env-file /path/to/staging-release.env -f infrastructure/deployment/cloudflare-staging/compose.yaml config --quiet
docker compose --env-file /path/to/staging-release.env -f infrastructure/deployment/cloudflare-staging/compose.yaml up -d --wait
docker compose --env-file /path/to/staging-release.env -f infrastructure/deployment/cloudflare-staging/compose.yaml ps
```

When replacing the API, replace the web and tunnel services with it because they share its network namespace. For an application rollback, select the previous compatible image pair, recreate the services together, then rerun the readiness and login probes. Never roll back a schema automatically. Restore the backup in an isolated environment and validate it before considering any recovery of a hosted database.

## Rehearse and record the result

- Check the Cloudflare Access denial, HTTPS sign-in, database-backed readiness and absence of a public NestJS listener. Record the image digests and migration count. Verify the configured hostname serves the deployed build.
- In Admin Settings request one test staff reset. Record arrival, successful use, rejection of reuse, failure of the old password, sign-in with username and the new password, and successful MFA. Keep reset links and credentials out of the evidence.
- In a synthetic branch, reconcile airline, staff and agent ticket counts to issued records. Trace a cash/bank split to two ledger legs. Reconcile partial and full refunds, customer and agency penalties, agency fee, due offset, payout and the Due List to the journals. Record the reviewer and accounting cutoff.
- Exercise normal staff concurrency and record p95 latency and failures. Restore a backup into an isolated target, verify the migration and ledger checks, and rehearse switching back to the recorded image pair in staging before declaring the release ready.

Finance sign-off is separate. Review FY2026, chart and mappings, the effective refund policy and tax treatment, and the opening balances for Seri Mechan Travel HQ before enabling live posting.
