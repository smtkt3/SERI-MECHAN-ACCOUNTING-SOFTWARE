# ADR-026 — First finance staff for the Seri Mechan Travel HQ replacement

**Status** Accepted on 7 December 2026 for the credential-backed HQ replacement. The installation owner assigned both HQ duties after verifying the staff identities.

## Decision

Authorize an installation-owner onboarding operation for the two company assignments in the [validated replacement review file](../../handover/HQ_REPLACEMENT_FINANCE_REVIEW.json). The operation belongs to the credential-backed local installation on port 54871, limited to the verified replacement tenant and Seri Mechan Travel company. The service on port 4866 is the existing preview.

## Why a decision is needed

The administrator signed in successfully and the HQ directory returned one staff member. Both named finance identities authenticated and each had zero active company roles. The live catalogue returned 15 roles and had no exact match for either request. The built-in Approving Officer includes general-ledger access. The administrator lacks fiscal-year management, period management, posting-configuration management and financial-configuration approval. Under the existing delegation rules, only an appropriately authorised tenant administrator can define custom roles, and an assigning administrator must hold the permissions being delegated.

The checker received HTTP 403 from the finance rule review, operational refund options and ledger journal endpoints. Those results establish the current denial of access. Positive review access requires a separate test after assignment. The database inventory contained one company, one branch, zero fiscal years, zero refund-rule revisions, zero journals and zero journal lines.

## Scope and controls

| Staff      | HQ assignment                                                                                                                              | End condition                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `preparer` | Prepare the FY2026 calendar, twelve monthly draft periods and the commercial refund proposal using the permission list in the review file. | Revoke after the draft readback or on termination of the setup session. The database also enforces a one-hour maximum for the issued grant. |
| `checker`  | Independently review the saved proposal through Settings. The role excludes operational ticket access, ticket costs and the ledger.        | Company-scoped assignment subject to normal access review and revocation.                                                                   |

The checker receives `accounting.refund_policy.approve` for the dedicated Settings approval operation. The existing general finance approval endpoint retains its original guard. The preparer’s company-scoped grant includes calendar writes and posting-configuration management for up to one hour. Membership resolution applies the expiry even to an already signed-in staff member. The installation records each grant and its expiry in the security audit. The owner closes the setup grant after readback.

Bind the installation, tenant, company, individually verified identities, duties, permission lists and temporary grant expiry in the approved request. The owner must authenticate independently of the two staff identities. Record the authorising principal, recipients, expiry and revocation in the security audit. Reconcile repeats against prior audit records and preserve revocations. The finance preparer must use their own MFA session for all draft writes. Existing anti-escalation, row-level security and maker/checker rules apply to ongoing administration. The earlier system-wide role proposal is outside this decision.

## Acceptance evidence after approval

1. Read back the company and branch identity in the replacement. Verify the effective permissions of both staff, including inherited grants. Exercise a different-company request in an isolated authorisation test.
2. From the preparer’s authenticated session, save 1 January–31 December 2026 and confirm twelve monthly periods, all in draft. Save and read back the commercial refund proposal. Leave its effective date pending.
3. From the checker’s session, verify that Settings shows the saved revision and that editing the commercial proposal, reading operational ticket costs and accessing ledger journals are denied. Verify that the preparer cannot approve the proposal.
4. Revoke the temporary grant, verify that the preparer’s current session has lost write access, and confirm the journal and journal-line counts remain zero. Finance retains the decision on the fee account, penalty-recovery account, tax treatment, effective date and opening balances.

The draft commercial proposal and executable refund posting policy have separate lifecycles. Approval of this onboarding decision authorizes neither policy activation nor any posting.

[Identity and authorisation architecture](ADR-012-authentication-and-authorisation.md) · [Replacement sign-in and verification](../../../infrastructure/deployment/local-hq/README.md)
