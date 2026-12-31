# Local Approval Centre

Extends ADR-045 and ADR-066 on MY and BD. Existing company, section, permission, assurance and ledger guards continue to apply.

## Owner setup

1. In **Approvals → Approval Settings**, set the posting authority for the owner and staff. Choose who can post directly, who needs review above a limit, and who always needs review. Existing mandatory checks still apply.
2. Select a primary reviewer for each transaction type. Choose independent reviewers for owner submissions. Optionally set a backup, a second reviewer and threshold, or a staff, role or branch assignment. Review the amount limit and expiry before selecting a temporary delegate.
3. For email, the owner must successfully test the preferred shared Accounts sender in **Mail Centre**. Select email for the relevant transaction types. A pending item remains in the inbox even when the sender is unavailable.
4. **Save routing draft** leaves approvals off. When ready, choose **Enable approvals** and confirm activation. Resolve all pending and blocked postings before turning routing off.

## Following an approval

**Pending Approvals** shows the open queue. Use **For my decision** to see items you can act on. Review the reference, amount, warnings and journal effect. Return or reject with a reason. A second review starts a fresh escalation deadline and requires a different reviewer. Only the last approval can initiate posting. If posting is blocked, check the cause before retrying the approved request.

**My Requests** shows submissions. **Approval History** keeps completed requests searchable by reference, person and reason. Opening a request shows its decision sequence and the journal link when posted. Turning routing off preserves this history.

## Local verification

Use isolated PostgreSQL restores for `tests/integration/company-owner.sql` (includes `approval-centre.psql`) and `tests/integration/receipt-multi-source-settlement.sql`. The mailbox rehearsal in `tests/integration/approval-mailbox.mjs` requires a disconnected container with a checked ID and sends only to loopback SMTP. The local browser check in `tests/browser/approval-centre.mjs` signs in and inspects the disabled state without saving settings.

## API behaviour

The versioned accounting/payment-approvals/settings POST accepts a complete routing revision with an explicit enabled flag. Saving a draft does not activate it. The separate activation command accepts expectedRevision and enabled. Only the current company owner can publish, activate or stop new routing. Pending decisions and blocked postings must be resolved first. A delegated reviewer is an existing eligible staff member, limited to a transaction kind, amount and time. The decision service checks current eligibility again under the company lock. No role grants are created.

GET accounting/payment-approvals returns scoped requests. GET accounting/payment-approvals/{id} returns the original ledger effect, risk indicators and ordered decision history. POST accounting/payment-approvals/{id}/decision requires an operation ID, expected version and digest. A return for correction closes that revision and retains a separate return decision. A revised submission needs fresh approval.

The local Mail Centre uses its test transport. Email carries an authenticated review link only. The server ignores the link as authority. Review, reject, return and retry always require a signed-in confirmation in the correct company. No posted data is modified by changing settings.
