# ADR-053 — Linked receipt corrections in the two local test companies

**Accepted by the owner, 19 December 2026.** Only the existing Malaysia 4866 and Dhaka 4868 test companies qualify. No hosted enablement. This is separate from the authority to post original sales in ADR-032, ADR-034 and ADR-036.

## Decision

Allow the original authorised operator of a directly posted manual ticket sale to correct it from Edit Receipt. Require the company’s active direct policy, effective date, supplier and branch, the original operator’s current role, ticket permissions and assurance, and an explicit local company opt-in. Apply only to the original open accounting period. Keep the same receipt number, customer and source identity. A receipt-specific name, phone or passenger correction does not rewrite a shared customer profile or a booking.

For a change in selling price, cost or the original automatic collection, allow Save Changes to post only the exact linked difference through the central journal gateway under a dedicated, scoped correction authority. Keep cash and bank eligibility, exact arithmetic, control mappings, credit limits, open items and period checks. No unrestricted posting or automatic bank operation. Block conflicts with refunded, imported, externally settled or otherwise ineligible documents. Keep independent approval requirements for protected outflows. Do not change any existing approval setting.

## Evidence and recovery

Keep all original journals, receipt versions, allocations and payment rows immutable. Store append-only correction versions with before and after values, reason, editor, time, source and journal references. Current reads and reports must reflect the latest committed version. Guard against stale edits, duplicate requests and uncertain commits. Verify both local profiles in disposable copies before activation. Retain a recovery backup and never post verification transactions to the installed books.
