# ADR-034 — Post collections entered on New Receipt

**Status** Accepted by the project owner on 10 December 2026 for localhost development and verification.

## Context

ADR-032 allows a confirmed ticket sale to post on Submit. Any cash or bank amount entered on New Receipt is currently saved as an intended collection. Staff must then create and post a Receipt Voucher before Collected, Balance and Cash Book reflect the payment.

## Decision

When an eligible new manual ticket sale includes money already received, Submit posts the sale and an automatically linked Receipt Voucher in one PostgreSQL transaction. A receipt with no payment posts the sale alone. Use the current sale journal and the current receipt-voucher journal effects. The payment journal debits each eligible cash or bank account and credits the historical receivable account through an allocation to the new sale.

Record each payment row with its exact amount, account, method, value date and required bank reference. Apply the total to this sale only, up to its selling amount. The collection uses the sale's accounting date and retains the entered transaction value dates as payment evidence. A partial collection leaves the unpaid amount in receivables.

Extend the effective-dated, independently approved company posting policy with an explicit opt-in for this collection path. The default is disabled. Require the operator to have both the existing sale permissions and collection permission. The approved policy issues separate, exact-command authorities for the sale and its linked collection. Bind the collection authority to the sale, immutable payment rows, allocation, company, operator, policy version and evaluated effects. Limit this authority to the linked collection created by the original Submit in the same database transaction. The general Receipt Voucher workflow continues to govern standalone collections.

Use the existing central accounting engine, open-period validation, effective-dated account eligibility, credit checks, exact decimal rules, numbering and audit trail. If the sale or collection fails, rollback both journals, documents, allocations and numbering together. Reconcile an uncertain result by the original Submit operation ID. Replaying it returns the original result without generating a second sale or collection.

Collected and Balance continue to read posted allocations. Cash Book and Receipts and Payments continue to read posted cash and bank journal movements. Show the automatically posted voucher from the sale detail. An older sale with an intended collection can be processed through its existing Receipt Voucher workflow.

A finance approver independent of the active sale policy's preparer can record a company-scoped approval or revocation against that exact policy version. An authorised configuration approver or the finance checker who approved that version can record the decision. The original approver must retain the ticketing approval permission. The decision takes effect at approval time under verified AAL2. It preserves the accounting policy's existing date range and immutable history. A new policy version uses its own approved collection terms.

## Local acceptance

- Post cash, bank, split, fully collected, partially collected and unpaid sales using disposable PostgreSQL.
- Reconcile the resulting sale, voucher, independent journal totals, statements, dashboard, Collected, Balance, Cash Book and Receipts and Payments. Check that issuing a voucher leaves sales and supplier balances counted once.
- Reject invalid payment accounts or dates, missing bank references, excess collections, closed periods, another company's account and operators without collection permission. Force a collection failure after the sale journal is staged to verify complete rollback. Verify exact operation replay and concurrent Submit.
- Enable the policy for the synthetic localhost company through independent finance approval. Verify the workflow at the current localhost address. Existing records and policy approvals retain their history. On 10 December 2026, the project owner authorised release through GitHub and Railway. Each hosted company requires its own independent collection-policy approval before automatic posting takes effect.
