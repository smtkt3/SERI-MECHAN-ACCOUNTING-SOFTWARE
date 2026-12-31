# ADR-073 — Native private country and operator staging

Approved by the owner for private staging on 31 December 2026. Extends ADR-025, ADR-040, ADR-042, ADR-043, ADR-049 and ADR-054 for this private rehearsal only.

## Decision

Serve my-private.seritrip.com, bd-private.seritrip.com and admin-private.seritrip.com on Cloudflare Workers and Containers. Use distinct Access applications with explicit owner-only policies and verify the matching Access JWT before compute. Disable public previews, workers.dev, origin exposure, client-controlled routing and automatic mutation retries. Keep the PC-based rehearsal, existing DNS records, local logins and live subscriber services independent.

Give each origin its own release-pinned image, service secrets, exact HTTPS origin and private loopback Nest API. Use staging-only Supabase Auth, verified memberships, role checks, MFA, strict TLS, secure cookies, separate session keys and encrypted TLS Redis stores. A single test operator instance may instead invalidate process sessions on restart. Never accept local test passwords or developer verification shortcuts. Never send live invitations or external transactions from the rehearsal.

Use isolated synthetic staging data only. Bind BD to an enrolled BDT company in a separate staging project and enforce the edition and allowed scope on every request. Keep the current MY subscriber model and its separate operator surface. This decision does not extend subscription provisioning to Bangladesh or allow production operator privileges. No schema changes on existing subscriber or HQ databases. Migrations remain separate from startup, runtime accounts stay least-privileged and all accounting invariants remain in force.

## Release checks and rollback

Check Access denials and authenticated delivery, origin isolation, session rotation and restart, country boundaries, operator authorization, posting and ledger agreement on synthetic data, capacity and restore before handoff. Keep unready origins closed. Validate the independent job worker before enabling background workflows. Roll back by removing the new routes or reverting to verified images. No automatic database downgrade or use of live data. Costs beyond the existing allowance require separate authorization.
