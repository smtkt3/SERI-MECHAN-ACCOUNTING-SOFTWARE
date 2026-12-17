# ADR-050 — Local Bangladesh administrator parity

17 December 2026. The owner requested the same local access for bd-admin as the Malaysia administrator, apart from country-specific settings. This decision applies to the single development tenant on 4868 only. It extends the installation described in ADR-047 to ADR-049. It does not change the hosted subscription model.

## Scope

The Malaysia test administrator has 79 explicitly catalogued workspace permissions and payroll preparation. The installed Bangladesh administrator already held payroll preparation among 13 permissions through subscriber_operations. Keep that assignment. Add the company_admin template for Dhaka Travel Desk and a dedicated bd_workspace_administrator role for the single local tenant. The frozen list in administrator.cjs matches the 79 Malaysian grants, including local role management, posting, approval and journal backdating. Do not automatically include future permissions. No platform privileges or additional payroll release or approval rights are granted.

The development installer authenticates against the fixed local database and issuer, verifies the existing provider subject, sole tenant and company, branch, currency, edition, active grants and exact permission codes. It creates an unassigned role through the normal tenant policy. The installer records both assignments and their security event in one transaction. Repeated setup checks the existing assignments and fails closed on conflicting roles. The two independent voucher reviewers and the payroll reviewer and treasury accounts keep their original permissions.

## Access and checks

On verified sign-in bd-admin opens the local company. The walkthrough remains a separate read-only view. The private API accepts the limited tenant-level role editor requests only on the bound development tenant, with verified rights. Staff invitations are captured locally. Email resets and external delivery are outside this localhost change. Existing authenticator, period, approval, separation of duties and journal checks apply. No business transaction or owner-direct posting policy is created by this setup.

Run AdminSetup and Verify on the installed development instance. The browser regression test in tests/browser/administrator-parity.mjs compares every administrator sidebar and Create path, with one country-specific substitution for MyInvois and Bangladesh Tax & VAT. The --restored option opens the 17 restored screens and checks the role form without saving it.
