# ADR-033 — Configurable authenticator settings

**Status** Accepted by the project owner on 9 December 2026 for a dedicated Seri Mechan Railway environment.

## Context

Settings currently supports enrolling and verifying a personal authenticator. Railway accepts password sign-in and requires verified multi-factor authentication (MFA) for protected actions. The project owner requested Settings options for full, partial, or no authenticator use. On 9 December, the owner clarified that Off means password-only operation throughout the approved workspace, including actions that currently require verification.

## Decision

Add an **Authenticator** section to **Settings → Account and sign-in**. Show the effective workspace policy and the controls available to the signed-in user.

| Setting              | Behaviour                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **On**               | Require authenticator verification for protected actions under the existing policy.                                                                                                                                                                                                                                                                                                  |
| **Selected actions** | Keep verification for protected actions. An authorised administrator can make ordinary monthly draft period generation password-only.                                                                                                                                                                                                                                                |
| **Off**              | Use password sign-in throughout the approved workspace. All otherwise authorised workspace actions proceed at password assurance without enrolling, asking for an authenticator code, or requiring an extra verification step. This includes opening fiscal periods, managing supplier records, granting workspace access, approving finance policy, and authorised posting actions. |

The default is **On**. **Off** is a specific exception for a Railway environment dedicated to the approved Seri Mechan tenant. Verify the production binding and isolation before enabling it. Shared deployments and platform-wide operations that cross tenant boundaries retain the enforced policy. A valid configuration must identify exactly where Off takes effect. Missing or invalid policy data uses the enforced default.

An authorised installation administrator confirms the transition to Off under the current policy. Once Off takes effect, the app uses password assurance across the approved workspace. Policy changes require permission, version checks, an audit reason, and a record of the administrator, scope, previous and new values, and time. Support restoration to On and session revalidation when switching to a stricter mode.

## Security and accounting guarantees

Keep Supabase as the identity authority and verify its signed session claims. Resolve policy from trusted server state after authenticating and verifying the user's scope. Apply the decision consistently at API, application and database boundaries. The authenticated user keeps their actual assurance level in the audit trail. A policy decision never fabricates a stronger assurance claim. Password compromise can grant the permissions of the affected account in Off mode.

Preserve role permissions, access revocation and delegation controls, company isolation, immutable audit history, ledger validation, and independent finance approvals. Under Off, the independent approver still signs in under a different authorised account, and the system records who approved. ADR-032 still requires an approved effective company posting policy, applicable account and supplier mappings, an open period, and the central journal controls. Eligible ticket receipts post on Submit after these prerequisites are satisfied.

Acceptance of this proposal is approval to develop the identified scoped exception to the production assurance requirements in AGENTS.md and the relevant ADRs. Update that governance and the affected command policies together before rollout. Limit approval to the named Railway workspace and verify that shared and cross-tenant routes enforce the original assurance rules.

## Verification and rollout

- Verify On, Selected actions, and fully disabled workspace operation on a disposable PostgreSQL deployment. Cover both an authorised password session and a session for a role without the requested permissions.
- Exercise normal entry, draft-period generation, opening a period, finance approval, authorised role changes, and protected posting in Off. Assert the app offers no authenticator prompt and the relevant backend commands accept the password session while enforcing their business rules.
- Verify that Off leaves independent approval and tenant boundaries in force, including with stale policy versions and simultaneous policy changes. Verify that returning to On restores verification prompts and backend enforcement.
- Verify the Railway environment is dedicated and the recovery point is usable before any production change. Leave the initial deployed mode On until an authorised administrator selects Off.

## Local development

The isolated localhost fixture can provision the setting for its synthetic tenant and administrator. Start it with `ERP_LOCAL_AUTHENTICATOR=1` and `ERP_DEMO_DEV=1` in `tests/browser/local-workspace.mjs` after building the API. It opens on port 3417 by default. The fixture stores its settings and audit events in disposable PostgreSQL and is separate from the credential-backed HQ installation.

In **Settings → Account and sign-in**, the synthetic administrator verifies with the current mode before saving **Off**. Test future actions from a new password-only session. Returning to **On** restores the verification requirement.

## Production rollout gate

On 9 December 2026, the linked Railway project had one production environment. Its ERP API connects to a database with three active tenants, including Seri Mechan. The linked production environment does not meet the dedicated deployment requirement. Keep the rollout pending identification of a dedicated environment or approval of separate rules for the shared environment.
