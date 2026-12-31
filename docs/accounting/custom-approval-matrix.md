# Custom approvals for MY and BD

Open **Approvals → Approval Settings** as company owner. Select **Custom** to preview a staff member and branch. Set reviewers, backup, escalation, notifications and any second review threshold for all 14 transactions. Saving a draft while Approval OFF is active leaves routing off. Activate Custom separately after saving. In live Custom mode publishing a new revision changes future decisions. Open requests retain their routing snapshot. Resolve them before switching modes.

| Personal rule | Effect                                                                    |
| ------------- | ------------------------------------------------------------------------- |
| Inherit       | Use the existing company decision.                                        |
| Direct        | Permit direct posting within existing permissions and any daily cap.      |
| Above limit   | Require review above the per-posting amount or remaining daily allowance. |
| Always review | Require an independent reviewer regardless of amount.                     |

Personal choices replace the default for this staff member. Existing staff, branch and role restrictions can lower the limit further. Templates copy editable rules for the selected person. Unspecified rows revert to Inherit. Removing a template leaves previously copied rules intact. A template never grants a role.

All 14 rows support Custom staff rules. These cover ticket sales, ticket collections, Receive Vouchers, payments and expenses, contra transfers, journals, supplier payments, supplier payment corrections, ticket refunds, supplier liabilities from invoices, standalone advances, credit applications, post-sale ancillaries and reissues.

In Custom, refunds and supplier payment corrections inherit independent review. Only a personal decision of Direct or Above limit can allow an eligible maker to post them on submission. With Approval OFF, owners and staff with the required posting rights can post them directly after confirming the impact and reason. The owner can subscribe to staff alerts separately in each mode. Strict always requires independent review. A missing permission cannot be granted through a template or a limit. Existing separate checks on reversals, payroll and other workflows remain in force.

**Notify owner** is the original option for direct postings across all staff. The first save in [Notification Settings](./owner-notifications.md) switches to company defaults and personal overrides across all modes, including transactions posted after review. Review emails remain separate. The bell includes unread posting alerts. Earlier direct entries remain in Approval History.

**Simulate approval** uses the selected person, branch, proposed rules and posted usage from the latest settings read. Use total journal debits in company currency. A sale can include both the customer receivable and supplier cost. Exact limits are inclusive. Each transaction type counts separately across branches by company-local posting day. Both approved and direct postings count for the original maker. A replay consumes no additional allowance. A zero-value reissue can still require review but has no monetary journal.

The database checks the actual effect under the posting lock. Previewing a decision does not reserve capacity. Posting rights, open periods, eligible independent reviewers and accounting setup still apply. A sale submitted with a credit application can require separate decisions. Submit standalone advances separately when a combined collection would exceed the limit.

## Local verification

Use only disconnected, disposable restores. Run the existing company-owner and multi-source rehearsals with the extra psql variable `check_custom=1`. For the latter also pass `check_strict=1`, `check_operations=1` and the edition-specific pricing flag. Run without `check_custom` for the Strict regression. The approval-centre browser test previews rules and templates without publishing.

For ADR-069 add `check_all14=1` to the Custom multi-source run and to the supplier split payment run with `paid=800` and `recipient=original`. The ledger checks roll back the direct posting before exercising the above-limit review path.
