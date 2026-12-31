# ADR-060 — Local corrections after supplier settlement

24 December 2026 · Accepted for the two local profiles by the user's instruction to extend ADR-059 to partial and full payments. Deployment to other profiles and production accounting policy are outside this decision.

Use the existing reviewed receipt adjustment and central journal gateway. The original supplier voucher and allocation, receipt identity, journal and reconciliation evidence remain immutable. Keep the receipt maker, company, branch, current open day, approval threshold and independent reviewer checks. Require supplier payment and correction authority for a paid source. Never initiate a transfer.

The payable belongs to a booking, sometimes shared by many tickets. Confirm who actually received the money once per affected payable, with a supporting reference. A payment to the original supplier stays there. After the ticket cost moves, remaining purchases on the same payable use that payment first. Show any excess separately as available supplier credit (a debit on that supplier's existing trade control). Do not count that credit as cash, income, customer payment or new expense.

For a payment actually received by the new supplier, record the allocation separately from the full cost change. Split amounts must fit both the original paid balance and the moved cost. Refuse unresolved payment work, conflicting bank evidence, stale previews and unsupported allocations. Do not rewrite bank history. Keep paid costs locked.

Resolve credit separately through reviewed, receipt-linked entries. Apply to a permitted open obligation of that supplier or record a confirmed refund with the actual receiving account, amount and evidence. Preserve the original receipt's action history. A pending request has no financial effect. Recheck open balances and authority on execution. Rehearse on network-isolated PostgreSQL restores and compare both books before and after activation.

## Operator workflow

1. Open the receipt and select **Edit Receipt**. Change the source on the affected ticket rows. Check the original supplier voucher against payment evidence.
2. For each affected paid booking, select **Original supplier** if the old supplier received the money. Select **Corrected supplier** if the new supplier received it, up to the transferred cost. Use **Split or specify amounts** to enter exact amounts received by each new supplier. The balance stays with the original supplier.
3. Provide the evidence reference and reason, confirm the ticket assignments and preview the balances. Send for approval. Independent reviewers use **Approvals → Receipt corrections**. After the required approvals, the maker posts the correction.
4. Check the source statements. To settle excess credit, reopen **Edit Receipt → Use credit** and submit a separate application to an eligible bill or record a refund already received. Supply its receiving account and a unique reference for a refund.

For example, when a whole 1,200.00 purchase moves, 800.00 was paid and the corrected supplier actually received 350.00, the old supplier holds 450.00 credit and the new supplier is owed 850.00. The bank balance and customer balance do not change during this correction.

## Regression checks

Use network-disabled, socket-only disposable copies of both country profiles with the latest migration. Run `tests/integration/receipt-paid-source.sql` with psql variables `-v paid=800` and `-v paid=1200` for each of `-v recipient=original` and `-v recipient=corrected`. Also run `-v paid=800 -v recipient=split`. Repeat the split case with `-v local_review=on` on the local baseline to test a branch preparer and company-wide reviewer using existing roles. The posting authorization inherits the supplier ticket’s branch. All fixtures roll back. The guarded browser scenario adds `--ancillaries --multi --correct-source --paid-source` to `tests/browser/receipt-booking.mjs`.
