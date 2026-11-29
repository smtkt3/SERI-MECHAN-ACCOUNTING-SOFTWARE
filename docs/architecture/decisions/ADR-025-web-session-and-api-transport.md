# ADR-025 — Web session and API transport

**Status** Accepted for the Phase 07 local workspace.

The browser uses same-origin Next.js routes. Next.js holds Supabase access and refresh tokens in a bounded server-side session store. The HttpOnly cookie contains an opaque random handle. The deployment target for this phase is a single Node process. A multi-instance deployment requires a shared session store and distributed refresh coordination under a separate deployment review.

A fresh Supabase JS client verifies the user through Auth. The store serialises refresh and authenticator changes for each handle and invalidates the handle on logout, expiry or identity change. Token rotation takes place in the server store, so concurrent requests do not depend on the order of browser Set-Cookie responses. Private responses use no-store. The web app requires the configured exact Origin and a same-origin action header on mutations. Safe return paths are relative workspace routes.

The BFF forwards only enumerated ERP operations to a fixed origin, using the signed-in user's bearer token and explicit tenant and company route parameters. The browser receives safe identity metadata and a non-credential workspace generation to identify requests from stale tabs. NestJS resolves memberships and permissions and owns all business and accounting effects. The web process has no database access. Authenticator enrolment and verification use Supabase Auth. A renewed session refreshes the workflow and review context for a new user confirmation.

The browser uses separate TanStack Query clients for each authenticated identity and company route. Protected data is held in memory. The local demo uses an isolated loopback Auth fixture to issue signed ES256 tokens for real NestJS and restricted PostgreSQL requests.

References [Next.js route handlers](https://nextjs.org/docs/app/getting-started/route-handlers) and [Supabase Auth JS](https://supabase.com/docs/reference/javascript/auth).
