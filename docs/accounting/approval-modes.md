# Company approval modes

Open **Approvals → Approval Settings** as the company owner. MY and BD each have their own settings and base currency. The active badge shows the saved mode. Picking a different card previews it.

| Mode         | Who can post                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval OFF | The company owner and staff can post any of the 14 transaction types directly within their existing posting permissions. A user with draft access alone can still only prepare drafts. |
| Custom       | The owner can restrict direct posting by transaction for owners and staff separately. Add staff, role or branch restrictions for narrower limits.                                      |
| Strict       | The owner and staff need independent review for all 14 supported transaction types.                                                                                                    |

## Set up the matrix

1. Select a staff member and branch to preview their rights. A person with no access still needs the right role. The all-branches view uses the lowest applicable branch limit.
2. Set the owner and staff limits under **Company Owner & Custom posting limits**. Save the limits. Use **Review** when every amount needs an independent decision. Limits use total journal debits in company currency. A ticket sale can include both the customer and supplier sides.
3. In **Reviewers and notifications**, assign an eligible primary reviewer per transaction. Choose independent backups, especially where the primary creates transactions too. A second reviewer can be required from a threshold. Configure a tested sender in Mail Centre before relying on email.
4. In **Custom limits by staff, role or branch**, leave an amount blank to always require review for that target. Additional restrictions can only narrow authority. A limit allows the exact amount, and review applies above it.
5. Save the rules, preview the resulting matrix, then activate and confirm the mode. Resolve outstanding approval requests before switching. Editing published rules can affect new submissions. Review requests retain their original reviewer plan.

## What gets reviewed

With **Approval OFF**, save a refund or supplier payment correction, check the financial impact and reason, then choose **Confirm and post**. A changed draft requires a fresh confirmation. Approval History records who posted, when, the reason and the journal. A pending review keeps its original workflow.

To monitor staff without requiring review, open [Notification Settings](./owner-notifications.md) under **Approvals**. The owner can configure posting alerts for all staff or individual people in every approval mode. The older **Notify me for staff** choices stay available until the first save on the new page. Existing direct postings remain in Approval History.

The [Custom matrix](./custom-approval-matrix.md) covers 14 transaction types. It defaults to review for refunds and supplier payment corrections until the owner explicitly configures eligible users. Period locks, permissions and ledger checks apply in every mode. Reversals, payroll, credit returns and custom service vouchers have independent controls.

Under Strict, approve the ticket sale first and submit the linked collection separately. A collection plan records intended payment. Check the posted collection before treating the sale as paid. Receipt corrections require review. Standalone advances, credit applications, post-sale ancillaries and reissues each require independent review.

Approval emails link to the authenticated review. Use the inbox when mail is unavailable. Check **History** for decisions, and verify the journal reference for final posting. A blocked posting needs investigation before retrying the existing request.

## Local verification

Use only isolated PostgreSQL restores for the SQL tests. The company-owner fixture includes the approval-centre checks. The receipt-multi-source-settlement fixture includes the Strict ticket rehearsal when run with the psql variable check_strict=1. The approval-mailbox test uses local SMTP. The browser check previews options without publishing any changes.

Run `tests/integration/owner-off-postings.sql` with `-v check_staff_off=1` for the separate staff rehearsal. It checks all 14 journals, access denial, missing or stale confirmation, history, replay protection and selective owner alerts. Repeat with `-v check_section_access=1` as well to check a staff profile with explicit section permissions. Omit both flags for the owner cases.
