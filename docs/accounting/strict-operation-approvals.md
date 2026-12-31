# Strict mode for advances and ticket changes

The company owner can configure four independent rules in **Approvals → Settings**. Saving reviewer assignments leaves the active mode in place. Activating Strict requires a separate owner action. Existing ten-rule configurations inherit the collection rule for advances and credit applications and the ticket sale rule for ancillaries and reissues until the owner customizes them.

| Action              | After final approval                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Standalone advance  | Record each cash and bank leg and recognize the advance liability.                                                                      |
| Apply credit        | Consume the available credit and reduce the open receivable on the selected receipt.                                                    |
| Post-sale ancillary | Update the original receipt and the applicable customer and supplier accounts.                                                          |
| Reissue             | Replace the ticket on the original receipt and post the price difference. A zero-value exchange has history without a monetary journal. |

A credit requested on New Receipt follows the sale. Approving the sale queues the application as a separate request. The credit is still available until that request posts. A standalone advance is distinct from an excess payment collected as part of a voucher.

The existing first reviewer, backup, second reviewer threshold, email preference, inbox and decision history apply. Thresholds use the reviewed journal's base-currency debit total. An approval does not grant new posting permissions. The original maker cannot approve. The second reviewer must be independent of the first.

Only one post-sale service change can wait for review on a receipt at a time. At final review the database checks the current permissions, branch, date, original receipt version, available credit, funding sources and exact journal effect as applicable. If the transaction changed, return the pending request and submit a fresh one. Never retry a financial write with a new operation ID after a lost response. Check the operation status and approval history first.

## Isolated verification

On network-disabled, socket-only disposable restores, run `tests/integration/receipt-multi-source-settlement.sql` with `check_strict=1` and `check_operations=1` plus the edition's existing pricing option. The included sale, collection, advance, application, ancillary and reissue cases check maker exclusion, stale credit, decision replay, journal balance, subledgers and mail queue entries. The fixture ends with a rollback. Use `tests/browser/approval-centre.mjs` to preview the fourteen rules without activating them.
