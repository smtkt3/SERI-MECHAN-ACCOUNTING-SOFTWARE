# ADR-054 — Private country and operator rehearsal

Approved by the owner for isolated testing on 19 December 2026. This staging exception extends the offline rehearsal scopes of ADR-040, ADR-042, ADR-043 and ADR-049. The owner approved the following revision on 20 December 2026. It replaces the original requirement for an owner-only Cloudflare challenge on both country sites. Production hosting, customer onboarding, public access to business records and live posting remain outside this decision.

## Scope

Run separate disposable Malaysia and Bangladesh Docker projects on the owner's test PC. Use only fresh credentials, synthetic records, local PostgreSQL, local Supabase Auth and the existing accounting engine. The staging operator manages only the isolated MY subscriber test service. BD retains its separate test company and login. No sharing of identities, database volumes or credentials with an installed workspace, HQ, a remote subscriber project or a provider. Do not use the temporary password-only profile. Preserve MFA and application authorization. Block external delivery and integrations.

## Entry points

Only the following three exact HTTPS hosts may use the dedicated named Cloudflare Tunnel. Keep private services, installed workspaces, API, Auth and database listeners out of ingress. Enforce host and origin, scope Secure and HttpOnly cookies to the issuing host, and disable caching. Continue to require the application's own login and authorization on each site. A browser session on one site never grants access to another.

- my-staging.seritrip.com and bd-staging.seritrip.com may display the MY and Dhaka application sign-in screens directly to the public. Only these two hosts can opt into application sign-in without Cloudflare Access. Serve only their own web routes and assets. Limit sign-in attempts. Require the existing application sessions, company and branch checks, permissions and MFA for protected operations. Keep the default gateway mode owner-only for rollback.
- admin.seritrip.com stays behind Cloudflare Access on every path. Permit only the designated owner email. Use Google as the single identity provider with instant authentication once the owner can sign in through it. Retain the current owner-only challenge until the Google client and owner identity have been verified. A Google session never replaces the console login or its MFA. Validate the signed Access token, issuer, expiry, exact application audience and owner at the gateway. Fail closed for missing or incorrect credentials and unknown hosts.

## Activation and recovery

Test the gateway before changing Cloudflare. Check each signed-out country root reaches its own sign-in page, assets load, workspaces require login, and the operator host and control endpoint always challenge signed-out users. Check session isolation, sign-out and the owner identity before retiring any working operator login method. Restore the owner-only policies and gateway mode to roll back. Stop the connector if protection cannot be verified. Preserve data and DNS. No paid resource, production migration, change of financial rules, mail cutover or deployment to another provider is authorized by this decision.
