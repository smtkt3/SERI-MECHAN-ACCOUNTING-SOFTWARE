# Company ownership on local editions

This rollout applies ADR-066 to the local accounting databases. The desktop Super Admin uses a hosted subscriber database. Its legacy seat count remains in effect until the subscriber database is separately upgraded. No customer data migration is part of the local rollout.

## Using the controls

1. Open Settings → Approval Rules. Check the name and the **You** marker. Standalone companies have no plan limit.
2. Under User Accessibility → Users, review seats before inviting staff. Choose a delegable company role. Active memberships and unexpired invitations reserve staff capacity. The verified subscriber owner is included separately on upgraded databases. Cancellation or expiry releases a reservation. Suspending a membership releases a staff seat. A login hold by itself does not release a seat.
3. Before requesting independent review, ensure a different eligible reviewer has approval and posting rights. Primary and fallback reviewers must differ. Eligibility is checked for each category. A second reviewer and threshold can be added. Existing inbox and notification delivery settings remain in effect.
4. Choose separate owner and staff controls for each row. Direct requires existing posting permissions and an eligible financial policy. Up to limit includes the specified amount in the company's base currency. The server verifies total base debits on the actual journal. Always review closes the direct path. Submit the draft for independent review. Only publishing changes the policy. A changed rule version requires a reload.
5. The seven rows apply to payments and expenses, contra, manual journals, supplier payments, hotel and incentive invoices, receive vouchers and ticket collections. The original ticket sale, corrections, reversals, refund and payroll controls remain separate. Posting rights and reviewer assignments are separate from ownership.
6. In a standalone company the current owner can nominate another eligible administrator. The nominee signs in to accept within 24 hours. The old owner can cancel while pending. Personal posting mandates and roles do not move with ownership. Review them separately. Hosted ownership remains bound to the subscriber identity.

## Verification

Use socket-only disposable restores with no network or outbound workers. Run the three migrations in order as the migration role. For each standalone copy, bind the operator-confirmed user via platform.enrol_company_owner within the scoped company transaction. That function requires the existing owner-managed posting mandate. The runtime has no execution grant.

Run the PostgreSQL fixtures in tests/integration with psql and ON_ERROR_STOP on those copies only.

- company-owner-provisioning.sql checks plan creation, business creation, synthetic provider activation, company permissions and the seat allowance. A synthetic operator remains on the disposable copy.
- company-staff-seats.sql checks reservations, cancellation, acceptance, release and restoration.
- company-owner-handover.sql checks two different administrators and loss of control by the former owner.
- company-owner.sql checks permissions, stale edits, direct and strict modes with active routing, threshold rejection, idempotency, independent review and balanced postings.
- receipt-multi-source-settlement.sql rehearses sale, collection, approvals, refund and supplier settlement. Choose check_pricing or check_manual to match the test pricing profile.
- tests/browser/company-owner.mjs checks the installed local UI without submitting a policy or inviting staff.

Never run the provisioning fixture on a shared database. No provider email delivery is required for these tests.
