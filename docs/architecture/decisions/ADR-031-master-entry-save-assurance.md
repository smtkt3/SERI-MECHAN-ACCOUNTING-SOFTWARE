# ADR-031 — Master Entry save assurance

**Status** Accepted on 8 December 2026. The owner directed permanent password-only Master Entry saves across all screens and explicitly approved a scoped backed-up production migration.

## Decision

Verified signed-in staff with the existing company permissions may save the Chart of Accounts fields offered by Master Entry, cash or bank receiving-account settings, agent and customer details and their encrypted profiles, asset register revisions, carriers, fiscal-year drafts including initial transition drafts, hotels, routes, sectors and sources. Save eligibility has no rehearsal deadline. Other Chart of Accounts attributes continue to follow the existing assurance policy when accessed through the wider API.

Party and profile access for Master Entry is limited to agent and direct-customer records and retains service-side company resolution, database authorization, encryption, version checks and document consent. The supplier maintenance workflow and its assurance policy stay in force. Existing role grants, audit, locks, accounting validations and idempotency remain applicable to all save paths. Ledger posting, calendar status changes, period generation and standalone deactivation commands follow their existing policies.

## Verification and rollout

Review and rehearse the migration with the restricted migrator on disposable PostgreSQL. Test all Master Entry screens with verified AAL1, and test restricted roles, foreign companies and representative operations outside Master Entry. Apply only the new migration after confirming the production target and securing a database backup or verified recovery point. Deploy the scoped API and web update, then verify service readiness without writing company records. This decision supersedes the initial-transition-draft restriction in ADR-030 and the Master Entry directory and profile save expiry in ADR-028 and ADR-029. The sale-draft rehearsal expiry is unaffected.
