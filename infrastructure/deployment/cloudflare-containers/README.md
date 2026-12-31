> For current country and operator images follow [Native staging](NATIVE.md). The original MY-only unbound profile below is retained for regression testing.

# Private Cloudflare Containers rehearsal

**Private staging.** This profile is for one synthetic Malaysia test company at `https://my-staging.seritrip.com`. There are no routes, preview URLs or workers.dev publication in the template. Keep the existing [Tunnel deployment](../cloudflare-staging/README.md), HQ, local console and Bangladesh service separate.

## Request path

1. Cloudflare Access should authorize named testers for the whole hostname. The Worker independently checks the signed Access application assertion using the configured team issuer and application audience before starting compute. App authentication and permission checks remain mandatory.
2. The Worker accepts only the staging origin, Next.js pages and static assets, session operations and the existing same-origin ERP gateway. It discards edge credentials and untrusted proxy headers. API mutations require the exact origin and application action header. It never replays a write.
3. A release-specific Durable Object starts one digest-pinned container and checks the Next.js sign-in page. The container launcher waits for database-backed API readiness before launching the web process. The web process listens on 3000 and forwards only authorized operations to NestJS on loopback port 3001. A child exit shuts down its peer.
4. Shared encrypted sessions require a separate TLS Redis endpoint. The server obtains the MY edition from the API deployment policy and verified company binding. A missing, stale or mismatched binding must deny access.

The two child processes receive distinct environment allowlists. They share a container, network namespace and OS user, so this is one trust boundary. Release review must address isolation before production use. The Worker gate and startup health check alone cannot prove successful login, session persistence or data isolation.

## Run the local checks

From the repository root, use the installed toolchain.

```sh
corepack pnpm exec tsc --noEmit -p infrastructure/deployment/cloudflare-containers
corepack pnpm exec eslint infrastructure/deployment/cloudflare-containers/gateway.ts
corepack pnpm exec vitest run infrastructure/deployment/cloudflare-containers/tests
```

Tests use synthetic signing keys, a local JWKS response and a simulated Durable Object binding. The Wrangler template requires the [Durable Object Container API](https://developers.cloudflare.com/containers/api/durable-object-container/) with the [durable_object scheduling policy](https://developers.cloudflare.com/containers/get-started/). Validate against an approved pinned CLI in a release environment before upload. No deployment command is included.

Build the two stages from the same reviewed source release. Use only a clean build context free of local credentials, scripts containing passwords and customer records. Both commands are local builds.

```sh
docker build --platform linux/amd64 -f infrastructure/deployment/subscribers/Dockerfile -t seri-my-local-base:review .
docker build --platform linux/amd64 --network=none --build-arg APP_EDITION=MY --build-arg APP_IMAGE=seri-my-local-base:review -t seri-my-local-staging:review infrastructure/deployment/cloudflare-containers
```

The wrapper replaces the subscriber launcher. Its offline image check rejects stale applications that lack the edition and Redis settings. It never applies migrations or creates a business.

## Prepare a private manifest

Use only the new, isolated staging organization. The approved migration history must include `20261215050000` or later, with an authorized synthetic company already bound to `MY` in `platform.company_editions`. Verify the tenant and staff membership independently. No HQ data, identities or keys may be copied.

For a future authorized upload, prepare a local copy of `wrangler.template.json` outside version control. Fill the account ID, the exact [Cloudflare Access team and application AUD](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/), the isolated Supabase project reference, and both occurrences of the same approved registry image SHA-256. Keep `main` relative to the Worker entrypoint in the release directory. The [named-image configuration](https://developers.cloudflare.com/containers/guides/image-management/) must use the immutable digest. Run the shape check before separately reviewing any route activation.

```sh
node infrastructure/deployment/cloudflare-containers/preflight.mjs /path/to/private-wrangler.json
```

The template deliberately fails this check while unconfigured. The check reads only a supplied JSON file or standard input with `-`. It validates shape, digest consistency, unpublished routes and known project exclusions. It cannot determine actual account ownership, billing, DNS, Access policy, role permissions or database contents.

Configure these six values separately via the protected staging secret store. Never include secret values in the manifest, container layers or logs.

| Worker secret                    | Required format                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_PUBLISHABLE_KEY`       | Staging Auth publishable key                                                                                                    |
| `DATABASE_URL`                   | Restricted `erp_app_runtime` PostgreSQL URL for the same project, Direct or Session Pooler on 5432, `/postgres`, no URL options |
| `ERP_SUPABASE_CA_B64`            | Base64 of the verified staging root CA certificate                                                                              |
| `MASTER_ENTRY_PROFILE_KEY`       | Independent 32-byte master entry key in hexadecimal                                                                             |
| `ERP_WEB_SESSION_REDIS_URL`      | Password-authenticated `rediss://` endpoint for staging sessions only                                                           |
| `ERP_WEB_SESSION_ENCRYPTION_KEY` | Independent 32 random bytes encoded as unpadded base64url                                                                       |

## Release gates

- The Workers Paid plan and usage charges need account owner approval. Verify [pricing](https://developers.cloudflare.com/containers/platform/pricing/), cold start, resource capacity, lifecycle and cost with a controlled pilot. Do not enable a public route in the template.
- Use a separate staging Supabase project, pre-provisioned synthetic users signing in by email, the exact Auth reset callback `https://my-staging.seritrip.com/reset-password`, MFA and a protected Redis instance. Rehearse a denied Access request, a successful sign-in, logout, session rotation, restart and denied cross-company requests. Check no authentication assertions, cookies or financial payloads appear in logs.
- Use the existing [financial and recovery checklist](../cloudflare-staging/README.md#rehearse-and-record-the-result) in the synthetic environment. Preserve a compatible image and manifest pair for rollback. Never automatically revert the schema.
- Admin, BD, public subscribers, privileged staff invitations, integration webhooks and asynchronous processing are outside this rehearsal. No service-role, migration or queue credentials are passed to it. The independently supervised BullMQ worker needs its own release and readiness evidence before any queued workflow is advertised.
