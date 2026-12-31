# Owner posting notifications · MY and BD

Go to **Approvals → Notification Settings** as the current company owner. The page shows only eligible staff in this company. The recipient is always the owner. Selecting a staff member controls whose work is monitored.

1. Select **All staff · Defaults**. For each of the 14 transaction types select In-app, Instant email, Daily summary or a combination. Leaving both channels off disables that rule. Save the defaults.
2. Select a person. An inherited row follows the defaults even when they change later. Changing one field overrides that transaction for the selected person. Use **Use default** to restore one row, or **Use all defaults** to restore every row.
3. **Copy settings** copies the chosen profile's effective rules into the current selection. It creates a snapshot. Check the target before saving. **Discard** restores the saved version.
4. For each minimum enter a base-currency amount with up to two decimals or leave it blank for any amount. Equality matches. The measure is the sum of journal debits, just like Approval Matrix usage. Ticket postings can include selling and supplier amounts. It is not a selling-price threshold.

The first save brings staff alerts into one profile across Approval OFF, Custom and Strict. Existing direct alert options apply until that save. The page starts with the current mode’s selections. Saving a profile leaves reviewer routing, access and previous postings unchanged. New postings use the original staff maker even when someone else performs final approval. Owner-prepared work, pending or rejected approvals and rolled-back transactions produce no new staff alerts.

## Inbox and email

The bell includes unread in-app alerts. **Approvals → Notification Settings → Notification history** lists all selected postings with the preparer, time, delivery status and authenticated journal link. **Mark read** acknowledges the in-app record only. Previous direct alerts also remain under Approval History.

Local delivery requires the owner's preferred shared Accounts sender with a successful test in Mail Centre. Both localhost editions capture SMTP in test mailboxes only. A matched email waits for that sender. Daily messages group a completed local calendar day using the company time zone. A failed or uncertain delivery appears in the owner inbox. For a waiting email, the fallback appears five minutes after its due time. A worker losing confirmation after a claim leaves the delivery uncertain once the lease expires. Investigate before resending. A new owner cannot read the previous owner's notifications.

## Isolated verification

Use the disconnected database fixtures only. Run the owner-notice-mailbox rehearsal with the edition, disposable container name and verified ID. It checks all 14 postings, personal overrides, limits, private inbox, captured local messages, failure and read history. Run company-owner.sql with check_custom=1 and check_notices=custom, then with check_notices=strict, for final approval coverage.

The Approval Centre browser rehearsal uses Discard by default. With `ISOLATED_OWNER_NOTICES=1` the test also captures the MY form request or BD server action, validates the submitted rule and runs the save on the matching disconnected database identified by `PAY_QA/my-qa.id` or `PAY_QA/bd-qa.id`. It returns that result to the form and rolls the change back. Company notification preferences stay unchanged.
