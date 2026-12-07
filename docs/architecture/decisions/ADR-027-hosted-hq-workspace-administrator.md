# ADR-027 — Hosted HQ workspace administrator

**Status** Accepted and applied to the hosted HQ company on 7 December 2026.

Before this decision the hosted HQ administrator held only the company administrator template. The installed system roles do not grant ticketing, master data or exception workflows. The one-time procedure in ADR-026 applies to a local installation. Ordinary administrators cannot grant permissions they do not hold.

## Decision

Authorize the installation owner of the hosted rehearsal to provision one company-scoped role for the verified HQ administrator of Seri Mechan Travel. Limit the assignment to the existing HQ company in its existing tenant. Give this role the implemented permissions for ticketing, master data, reports, collections and supplier payments, exceptions, company financial configuration, journals and company approvals. Include the access checks for the dashboard, finance review and company settings. Use an explicitly reviewed permission list. Future permissions require review. Preserve the existing company administrator role.

Use a separately authenticated installation operator and an audited, transactional provisioning operation. Verify the project, tenant, company, branch, active administrator membership and provider subject. Fail on conflicting identities, roles or prior revocations. Limit installation writes to this role and assignment. Preserve runtime row security, MFA, maker/checker checks, closed periods and approved-policy requirements. Record the operator, target, permission list, reason and resulting assignment. Revoke through the existing role assignment workflow.

Tenant governance, platform administration and staff in other companies are outside the assignment. Role-template creation and editing continue to require the tenant role administrator. Finance retains opening-balance and posting-policy sign-off.

## Acceptance

Read the effective permissions through the identity resolver for the linked subject. Check every company navigation group and the capabilities used for draft entries, reporting, approvals and settings. Verify company isolation, separation of duties, and the empty journal and ticket counts. Report which workflows were verified using authenticated requests and which were checked against the permission catalogue.

The hosted identity resolver returned 74 effective permissions across the two company assignments. All 73 implemented company and branch permissions and all 19 distinct sidebar permission checks were present. The new role had one assignee and one grant audit event. HQ had zero ticket documents and zero journals. Seven permission tests passed. Verification exercised the resolver and checked the navigation requirements without posting a transaction or entering the administrator password.
