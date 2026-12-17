# ADR-044 — Delegated local console operators

Approved by the owner on 16 December 2026 for Phase 2 of the subscriber console on 4867.

Only an existing verified platform owner may invite a dedicated operator, change their role or suspend or resume their access. No owner promotion, owner replacement, customer identity reuse, accounting company grant or transfer of business ownership. Bind invitations to distinct Supabase subjects and use existing password setup and MFA. Keep ADR-037 and ADR-043 installations isolated.

Use an operator-tenant membership with a restricted tenant role for delegates. Check verified scope, AAL2, active identity, membership, role and the current operator assignment on the server and in PostgreSQL. Provide explicit role-specific commands and minimal read projections for business administration, billing, support, technical operations and audit. Never delegate general platform management, staff impersonation, customer credentials, financial posting or the owner settings gateway. Serialize changes with assignment checks and audit the actor. Reject stale versions.

Security controls apply to this local console process. Keep sessions in memory. Do not store password, token or authenticator material in settings or history. Record backup evidence separately from actual backup execution and provider verification. Planned hostnames never control network requests, DNS, links or credentials. No infrastructure or customer-data changes are implied by saving a plan.
