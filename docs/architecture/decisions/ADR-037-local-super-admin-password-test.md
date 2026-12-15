# ADR-037 — Password-only Super Admin test on loopback

**Scope** The owner requested temporary password-only testing on localhost 4867 on 15 December 2026. This applies exclusively to the isolated local subscription test fixture. No change is authorised for the standard operator, HQ, subscriber MFA, a shared environment or a hosted release.

The test profile has its own PostgreSQL volume, local Supabase issuer keys, tenant, server-side test switch and certificate. Only the test operator may use password assurance for the subscription console, through the existing use-case assurance mechanism. The API must still resolve a valid signed password session, platform role, permission and tenant. PostgreSQL checks the dedicated test database, operator identity, and a maximum of 168 hours since the test tenant was created. Use real assurance in the audit trail. No factor is stored or simulated. No global MFA setting is changed.

Use synthetic data only. The test window is set when the profile is created. Restarting must never extend it. The standard profile can be restored earlier without deleting either installation. Use the existing authenticator flow for the standard operator. Test the normal denial, isolation and expiry conditions independently of the UI.
