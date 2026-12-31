# ADR-059 — Local receipt and payment corrections

The owner requested this extension of ADR-053 for the enrolled MY 4866 and BD 4868 test companies only. The migration preserves roles and existing outflow approvals. The owner separately authorized the three ticket permissions in the local BD reviewer installer for voucher reviewer 1 only.

Use a separate financial correction command for an original manual sale. Keep the original document number, vouchers, allocation rows and journals. Record the corrected view and reason in append-only versions. The operator must still qualify for the current company, branch, original sale, posting, receipt service and, for collections, collection policy. The central journal gateway verifies the exact effect on the current local open day. No backdating, physical transfer, customer payout or change to a settled supplier document.

Require independent review of reductions in collections, undo, customer credits, prior dates and bank review conflicts. A stricter local rule can also require review of all price or account changes. Where payment approval routing is active, honour the configured correction reviewers and second threshold. Only the original maker can execute an approved, unchanged preview. Reject expired, changed, out-of-scope or replayed changes. Show pending review separately from posted results. Credits are unresolved overpayments on the customer's statement. Never recognise them as income or initiate a refund automatically.

Test all changes on disconnected disposable copies before updating the local runtimes. Preserve the real books and profiles.

## Using the controls

1. Open a posted manual sale you entered. Choose **Edit Receipt** to correct ticket sources, fares, included ancillaries, later services, reissues or split payments. **Edit payment** opens the matching collection. The payment must be yours and allocated to that single sale. A sale with a refund or change draft is ineligible.
2. Enter the reason and preview the changes to selling, cost, collection and balance. Check the account names and any duplicate warning. Confirm or submit for independent approval. An accounting correction never moves funds between bank accounts.
3. A reviewer uses **Approvals → Receipt corrections**. After the required decisions, the original operator posts from the same panel. If the date, policy, document or supporting amounts have changed, withdraw the outdated request and preview again.
4. Use **Settings → Approval Rules** to require review for every price change or every collection change. The mandatory reviews remain in effect. The **Correction report** on the receipt list filters by branch, staff and date.

## Correct a ticket supplier

Choose a source on the ticket row, or select several rows and assign them together. The header source applies to the first booking. Check the assignments, confirm the sources, give the reason and choose **Save Changes**. Review the ticket numbers, old and new suppliers and amounts. The current supplier cost includes linked services. Save passenger or journey changes separately.

Source corrections require independent review. The maker posts the approved correction in **Approvals → Receipt corrections**. The system transfers the payable on the open business day, preserving the original journal, receipt number, flight details and payment records. A source-only move leaves sales, cost of sales, customer balances and cash unchanged. If a supplier payment is pending or allocated against the original payable, resolve it with finance first. A correction never transfers cash between suppliers.

## Regression check

On disconnected test copies, run `tests/integration/receipt-source-corrections.sql` for repeat edits, combined changes, replay and rejection checks. Use `-v correct_source=1` with `receipt-multi-source-settlement.sql` to cover both reviewers, refunds and supplier settlement after reassignment. Use `--ancillaries --multi --correct-source` with the receipt browser fixture to check the editor, preview and reopened version.

On isolated copies of the two prepared test profiles, run `tests/integration/receipt-services-rehearsal.sql` with psql variable `controls=1` after applying the migration. It includes the rollback-only correction cases, including a temporary second bank and review fixtures. Run without that variable for the original service and historical date checks. The Playwright fixture in `tests/browser/receipt-booking.mjs --ancillaries --fit` expects a disconnected, labelled correction QA database copy at the preceding migration and applies this migration inside its rollback transaction. Never point these fixtures at working books.
