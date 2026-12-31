# Ticket supplier, agent and customer accounts

In Master Entry, open Supplier Info, Agent Info or Customer Info in company view. Select **New supplier**, **Add agent**, **New customer** or **Edit**. Shared is the default. Each supplier or customer still has an individual statement.

| Directory       | Field              | Dedicated account                       |
| --------------- | ------------------ | --------------------------------------- |
| Supplier        | Payable account    | Current liability with a credit balance |
| Agent           | Receivable account | Current asset with a debit balance      |
| Direct customer | Receivable account | Current asset with a debit balance      |

Select an eligible, unused posting account or use **New account** then **Create and select**. The latter saves an account immediately. Save the directory form to assign it. A dedicated account stays reserved for that party, even after a return to Shared. Cash, bank, card and existing posting mappings are excluded. Use a supplier account for its linked ticket sources. A card remains a separate purchase source.

## Existing balances

An account change requires a reason. With no open items, the assignment takes effect on save. With open items, the existing account stays active while an independent finance reviewer checks the request under **Approvals → Account transfers**. The reviewer needs journal approval and posting rights for the company. A requester cannot approve their own change.

**Approve and post** transfers the open amounts by branch. Original receipts, payments, allocations and posted journals stay in place. Bank and cash balances do not move. Reject or withdraw a stale request and submit a new one if the open items or company date have changed. Use the current company date for activity after a transfer. A dated posting before the last switch is blocked.

## Rehearsal

Use only disposable, network-isolated PostgreSQL copies with the local rehearsal profiles and earlier policy dates expected by the test fixtures. From tests/integration run each script in its own psql session with ON_ERROR_STOP enabled.

- Run receipt-multi-source-settlement.sql with the default settings for shared balances.
- Repeat with dedicated_controls=1 and correct_source=1 for ticket supplier corrections followed by refunds and supplier payments.
- Run refund-workbench.sql with dedicated_controls=1 for a dedicated agent sale, initial assignment, supplier transfer, customer return to shared, duplicate approval and refund cases.

Each script rolls back. Compare journal lines to open items and confirm the working companies have no rehearsal assignments or journal changes.
