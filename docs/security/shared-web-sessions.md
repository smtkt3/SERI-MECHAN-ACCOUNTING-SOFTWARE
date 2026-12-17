# Shared web sessions for a container rehearsal

The Next.js server can share opaque workspace sessions between replicas. This is
an opt-in deployment profile for [ADR-025](../architecture/decisions/ADR-025-web-session-and-api-transport.md).
Deployments without any of the three settings below retain their single-process
store. The local desktop subscriber profile rejects Redis. No accounting tables,
grants, ledger entries or provider credentials are changed by selecting a store.

## Settings

| Web server environment variable  | Value                                                                                                                                          |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERP_WEB_SESSION_STORE`          | `redis` on every replica in the rehearsal                                                                                                      |
| `ERP_WEB_SESSION_REDIS_URL`      | Secret authenticated `rediss://` URL. Query parameters and fragments are forbidden. Only a synthetic loopback app can use `redis://127.0.0.1`. |
| `ERP_WEB_SESSION_ENCRYPTION_KEY` | Secret 32 cryptographically random bytes encoded as 43 unpadded base64url characters. Generate in the deployment secret manager.               |

All replicas of a site must use the same app and Auth origins, encryption key
and Redis endpoint. Use a separate key for each site and environment. A key
change invalidates that site's session namespace. Drain old replicas as one
group to prevent intermittent logout and never restore an old session snapshot.
Treat an uncertain Redis failover as a reauthentication event. Rotate the secret
and restart the group before reopening traffic if the store could contain data
from before a logout.

Use an isolated, private Redis primary with a dedicated credential, TLS server
certificate verification, no eviction and sufficient headroom. Keep it separate
from queue and reporting workloads. The session client uses Lua scripts and
requires EVAL and EVALSHA plus the script commands under `erp:sessions:*`. No database
credentials or Supabase service-role key belong in the web runtime. Check
availability and latency on the target network before enabling this profile.

## Guarantees and limits

- The browser keeps its original HttpOnly opaque cookie. Redis contains keyed
  handle and subject digests. AES-256-GCM protects provider tokens, user ID,
  generation and expiry with a fresh nonce, bound to the site and handle.
- Redis time controls the eight-hour deadline and the 1,000-entry limit per
  site. Refresh and MFA updates require an exclusive per-session claim.
  Concurrent requests wait up to 8.5 seconds plus transport time. A lost writer
  invalidates the session after 35 seconds. Access to an unresponsive store
  fails closed. Redis connect and command timeouts are two seconds each.
- Logout removes the handle before provider sign-out. A delayed refresh cannot
  recreate it. Recovery invalidates the user's handles in the same site before
  credential replacement and again after success. This can end existing
  sessions even if the provider subsequently rejects the password.
- Supabase and the API retain authority over identity and access. The store
  never caches permissions or financial data. For the limits of provider-wide
  revocation see [the existing policy](./session-revocation-policy.md).

## Rehearsal

Run `corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/web-sessions.test.ts`.
The suite starts a disposable Redis on loopback and uses the local Auth
fixture. It uses separate web module instances and Redis connections, with an
in-memory cookie jar. It exercises recovery, rotation, competing requests,
logout, expiry, tenant-independent site isolation, capacity and tamper failures.
Before rollout, also exercise actual Next.js containers through the private
Cloudflare staging hostname, verify sign-in across a container replacement,
test Redis interruption and secret rotation, and measure login and dashboard
latency. Local tests do not verify any hosted services.
