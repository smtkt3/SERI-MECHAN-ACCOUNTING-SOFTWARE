# ADR-054 — Private country and operator rehearsal

Approved by the owner for isolated testing on 19 December 2026. This staging exception extends the offline rehearsal scopes of ADR-040, ADR-042, ADR-043 and ADR-049. The owner approved the following revision on 20 December 2026. It replaces the original requirement for an owner-only Cloudflare challenge on both country sites. Production hosting, customer onboarding, public access to business records and live posting remain outside this decision.

## Scope

Run separate disposable Malaysia and Bangladesh Docker projects on the owner's test PC. Use only fresh credentials, synthetic records, local PostgreSQL, local Supabase Auth and the existing accounting engine. The staging operator manages only the isolated MY subscriber test service. BD retains its separate test company and login. No sharing of identities, database volumes or credentials with an installed workspace, HQ, a remote subscriber project or a provider. Do not use the temporary password-only profile. Preserve MFA and application authorization. Block external delivery and integrations except for the following owner-approved Phase 1 testing scope.

## Limited account mail and availability

The owner approved Phase 1 for local development first, then GitHub and Cloudflare staging. Keep all existing mailbox, tenant, membership, MFA, financial and hosting boundaries. Permit activation, password reset and security notifications to one explicitly configured test mailbox on the verified notify.seritrip.com sender. Only the staging platform owner and the staging BD owner can use that mailbox in place of an internal sign-in alias. Other accounts require their own eligible, verified address or a version-checked invitation to the approved contact. Never default arbitrary aliases or missing addresses to the owner. Do not deliver to customers or use production credentials. Use fixed HTTPS links for the three staging sites. Local testing uses disposable identities and captured mail.

Keep the owner portal behind Google Access on every path. Password recovery does not authorize a role change, clear a factor, reactivate a suspended account or transfer an account. Suppress account enumeration. Require short-lived one-time proofs, revoke sessions after success and log outcomes without credentials. Keep all privileged provider calls internal. Permit health probes, bounded connection recovery and a second instance of the existing tunnel connector, with no change to the access policy or database network. Preserve an offline rollback path.

## Private Calendar and billing notifications

The owner extended this test on 21 December 2026 to include Calendar, linked bills, payable accounts and existing subscription notices. Restrict every send to the one approved staging mailbox. Enrol only the designated synthetic MY subscriber owners and the BD test owner. Recheck active identity and membership, the company calendar permissions and the current subscription on each poll. This permission does not apply to other users, other addresses, real customer delivery or other environments.

Keep country time zones, the existing Calendar leases, independent MY and BD archives and signed delivery updates. Use the private server-side adapters only. Do not copy Calendar notes, bill details or monetary amounts to the email service. Do not create a BD subscription or change a payment to exercise the feature. A test may use a fixed, clearly labelled message with no caller-supplied content. Enrolment is opt-in per staging installation. No public trigger or new provider key is required.

## Entry points

Only the following three exact HTTPS hosts may use the dedicated named Cloudflare Tunnel. Keep private services, installed workspaces, API, Auth and database listeners out of ingress. Enforce host and origin, scope Secure and HttpOnly cookies to the issuing host, and disable caching. Continue to require the application's own login and authorization on each site. A browser session on one site never grants access to another.

- my-staging.seritrip.com and bd-staging.seritrip.com may display the MY and Dhaka application sign-in screens directly to the public. Only these two hosts can opt into application sign-in without Cloudflare Access. Serve only their own web routes and assets. Limit sign-in attempts. Require the existing application sessions, company and branch checks, permissions and MFA for protected operations. Keep the default gateway mode owner-only for rollback.
- admin.seritrip.com stays behind Cloudflare Access on every path. Permit only the designated owner email. Use Google as the single identity provider with instant authentication once the owner can sign in through it. Retain the current owner-only challenge until the Google client and owner identity have been verified. A Google session never replaces the console login or its MFA. Validate the signed Access token, issuer, expiry, exact application audience and owner at the gateway. Fail closed for missing or incorrect credentials and unknown hosts.

## Activation and recovery

Test the gateway before changing Cloudflare. Check each signed-out country root reaches its own sign-in page, assets load, workspaces require login, and the operator host and control endpoint always challenge signed-out users. Check session isolation, sign-out and the owner identity before retiring any working operator login method. Restore the owner-only policies and gateway mode to roll back. Stop the connector if protection cannot be verified. Preserve data and DNS. No paid resource, production migration, change of financial rules, mail cutover or deployment to another provider is authorized by this decision.
