# Agent Management Centre

Open **Contacts → Agent Management** and search by code or name. Choose **Open** to see the agent's account. The MY and BD workspaces use their own company currency, business date, branch scope and staff permissions.

## Work with an agent

- Choose **New Receipt** for a ticket sale or **Receive Voucher** to collect against an existing sale. Both carry the selected agent forward.
- Use **Oldest due first** to distribute a payment across the oldest open ticket receipts, up to 60 at once. **Manual allocation** lets you choose the receipts and amounts. Check the amounts applied, still due and in excess before submitting.
- Use **Receive Advance** to hold money for later. In **Credits & Advances**, review the branch, the amount reserved and the amount still available before applying credit or requesting its return. Opening the page does not apply a credit.
- Open **Statement** for the agent statement and Excel export. **Email / Print Statement** opens the report controls. Confirm the recipient, date range and agent before sending.
- To chase a balance, choose **Outstanding → Follow up** on its receipt. Select the collector, record the conversation and choose the next reminder. The agent's promised payment date can differ from the reminder date. Escalation and promises do not change the amount due.

## Understand the totals

Ticket sales and received vouchers summarize posted documents. A service invoice linked to the agent has separate totals. Opening items, credits, refunds and allocations can make the outstanding balance differ from sales less receipts. Use the agent statement and linked source documents to investigate. Ticket profit is visible to staff authorized to see costs.

For example, apply a 2,900.00 voucher to two receipts of 2,500.00 and 1,000.00, oldest first. The first closes and the second still has 600.00 due. With 900.00 in cash and 2,000.00 by bank, the cash and bank accounts each receive their respective part. The voucher remains one document.

## Control new sales

Company-wide finance users with the appropriate permissions can review activity. Authorized managers can keep normal terms, hold new sales when ticket balances are overdue or suspend new sales. Record a reason when changing these rules. Existing permission, posting, period and credit limit checks still apply.

A requester can ask for one sale up to a specific amount. A different authorized person reviews the request on the agent's overview. An approval applies only to the requester on that company's business day. Posting consumes the exception. A later sale requires a fresh decision if the hold remains in place. Use **Activity History** to review the recorded decisions.

## Rehearsal

The [browser check](../../tests/browser/agent-centre.mjs) opens the local workspaces and exercises the agent actions without submitting documents. The [PostgreSQL test](../../tests/integration/agent-centre.sql) runs only against disposable socket-only databases through the receipt test setup. It rolls back the sample role, agent, decisions, reminders, sales, voucher and journals.
