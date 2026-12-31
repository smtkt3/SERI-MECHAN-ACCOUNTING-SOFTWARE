# Expense payment rehearsal · Malaysia and Bangladesh

**27 December 2026 · Synthetic data only**

The test used separate, network-disabled PostgreSQL 17 databases for MYR and BDT. Both started with zero journals, expense plans and calendar tasks. The same numerical inputs were used in each base currency. No exchange rate or conversion was applied.

## Results for each edition

| Expense type       | Example        |         Bill | Cash portion | Bank remainder | Separate bill paid in full by bank |
| ------------------ | -------------- | -----------: | -----------: | -------------: | ---------------------------------: |
| Fixed recurring    | Office rent    |     1,200.00 |       450.00 |         750.00 |                           1,200.00 |
| Variable recurring | Electricity    |       213.75 |        80.25 |         133.50 |                             213.75 |
| One-time           | Printer repair |       145.90 |        50.00 |          95.90 |                             145.90 |
| Instalment         | Water filter   |       320.50 |       100.50 |         220.00 |                             320.50 |
| **Total**          |                | **1,880.15** |   **680.75** |   **1,199.40** |                       **1,880.15** |

Each type had two bills. The first received a partial cash payment followed by a bank payment. The second was paid in full by bank. Both routes finished with zero due on all eight tested bills.

## Ledger reconciliation

| Ledger category |    MYR debit |   MYR credit |    BDT debit |   BDT credit |
| --------------- | -----------: | -----------: | -----------: | -----------: |
| Expense         |     3,760.30 |         0.00 |     3,760.30 |         0.00 |
| Cash in hand    |         0.00 |       680.75 |         0.00 |       680.75 |
| Bank            |         0.00 |     3,079.55 |         0.00 |     3,079.55 |
| Payable         |       213.75 |       213.75 |       213.75 |       213.75 |
| **Total**       | **3,974.05** | **3,974.05** | **3,974.05** | **3,974.05** |

The split electricity bill was recognised as a payable first. That journal created no payment. The two payments cleared the payable without duplicating the expense. Each database retained 12 posted payment vouchers and 1 recognition journal for independent verification, with 26 ledger lines and zero reserved amounts. The test matched each journal to its expected accounts, date, currency, company, workflow and amount. A second database session independently checked committed totals.

## Calendar and safeguards

- Each partial payment kept its bill open with two reminders. Full payment marked it done and removed both reminders. All 12 future cycles in each edition stayed open after the eight tested bills cleared.
- Electricity changed from an estimated 180.00 to a confirmed 213.75. Moving its due date removed the old task from that date. Reminder checks used 09:00 local time, three days and one day before the due date, in Asia/Kuala_Lumpur and Asia/Dhaka.
- Replay returned the same posting receipt. The gateway rejected stale vouchers, payment of an unconfirmed estimate, overpayment by 0.01 and skipping a partially paid bill.
- Extra checks covered month-end dates, template creation and archival, confirming monthly bills, editing future expenses, skipping and restoring a cycle, pausing, resuming, cancelling, and denying access from another company or a branch-only context.

## Instalment payoff and display

In a separate rolled-back check per edition, the test paid the last two instalments individually for one plan and consolidated them into an early payoff of 641.00 for the other. Three additional bank vouchers cleared 1,282.00 across the two plans. The system kept previously paid cycles intact and removed the redundant reminder. These supplemental vouchers are excluded from the totals above.

The progress bar originally showed 2/3 for the fully settled early-payoff plan. The correction counts the combined cycles only when the outstanding bills have cleared. The tests also cover unposted, reserved, partially paid and skipped cycles.

## Journal evidence

Amounts are in the indicated local currency. The journal amount is the value of one balanced side. Paid and due are cumulative for the individual bill after that step. The journal numbers below belong only to the temporary test databases.

### Malaysia · MYR

| Test journal      | Expense        | Action         | Journal amount | Paid to date |    Due | Calendar | Reminders |
| ----------------- | -------------- | -------------- | -------------: | -----------: | -----: | -------- | --------: |
| DEMO-J-P07-000001 | Electricity    | Record payable |         213.75 |            0 | 213.75 | open     |         2 |
| DEMO-J-P07-000002 | Rent           | Cash portion   |         450.00 |       450.00 | 750.00 | open     |         2 |
| DEMO-J-P07-000003 | Water filter   | Cash portion   |         100.50 |       100.50 | 220.00 | open     |         2 |
| DEMO-J-P07-000004 | Printer repair | Cash portion   |          50.00 |        50.00 |  95.90 | open     |         2 |
| DEMO-J-P07-000005 | Electricity    | Cash portion   |          80.25 |        80.25 | 133.50 | open     |         2 |
| DEMO-J-P07-000006 | Rent           | Bank remainder |         750.00 |      1200.00 |   0.00 | done     |         0 |
| DEMO-J-P07-000007 | Water filter   | Bank remainder |         220.00 |       320.50 |   0.00 | done     |         0 |
| DEMO-J-P07-000008 | Printer repair | Bank remainder |          95.90 |       145.90 |   0.00 | done     |         0 |
| DEMO-J-P07-000009 | Electricity    | Bank remainder |         133.50 |       213.75 |   0.00 | done     |         0 |
| DEMO-J-P07-000010 | Rent           | Bank in full   |        1200.00 |      1200.00 |   0.00 | done     |         0 |
| DEMO-J-P07-000011 | Water filter   | Bank in full   |         320.50 |       320.50 |   0.00 | done     |         0 |
| DEMO-J-P07-000012 | Printer repair | Bank in full   |         145.90 |       145.90 |   0.00 | done     |         0 |
| DEMO-J-P07-000013 | Electricity    | Bank in full   |         213.75 |       213.75 |   0.00 | done     |         0 |

### Bangladesh · BDT

| Test journal             | Expense        | Action         | Journal amount | Paid to date |    Due | Calendar | Reminders |
| ------------------------ | -------------- | -------------- | -------------: | -----------: | -----: | -------- | --------: |
| BD-TEST-TEST-2026-000001 | Electricity    | Record payable |         213.75 |            0 | 213.75 | open     |         2 |
| BD-TEST-TEST-2026-000002 | Rent           | Cash portion   |         450.00 |       450.00 | 750.00 | open     |         2 |
| BD-TEST-TEST-2026-000003 | Water filter   | Cash portion   |         100.50 |       100.50 | 220.00 | open     |         2 |
| BD-TEST-TEST-2026-000004 | Printer repair | Cash portion   |          50.00 |        50.00 |  95.90 | open     |         2 |
| BD-TEST-TEST-2026-000005 | Electricity    | Cash portion   |          80.25 |        80.25 | 133.50 | open     |         2 |
| BD-TEST-TEST-2026-000006 | Rent           | Bank remainder |         750.00 |      1200.00 |   0.00 | done     |         0 |
| BD-TEST-TEST-2026-000007 | Water filter   | Bank remainder |         220.00 |       320.50 |   0.00 | done     |         0 |
| BD-TEST-TEST-2026-000008 | Printer repair | Bank remainder |          95.90 |       145.90 |   0.00 | done     |         0 |
| BD-TEST-TEST-2026-000009 | Electricity    | Bank remainder |         133.50 |       213.75 |   0.00 | done     |         0 |
| BD-TEST-TEST-2026-000010 | Rent           | Bank in full   |        1200.00 |      1200.00 |   0.00 | done     |         0 |
| BD-TEST-TEST-2026-000011 | Water filter   | Bank in full   |         320.50 |       320.50 |   0.00 | done     |         0 |
| BD-TEST-TEST-2026-000012 | Printer repair | Bank in full   |         145.90 |       145.90 |   0.00 | done     |         0 |
| BD-TEST-TEST-2026-000013 | Electricity    | Bank in full   |         213.75 |       213.75 |   0.00 | done     |         0 |

## Test boundary

The rehearsal used the application’s PostgreSQL expense, voucher, posting and calendar functions under the scoped runtime role. The server-side test supplied a synthetic authorised actor and assurance context. It did not send email, initiate bank transfers or use live posting credentials. Browser checks used the synthetic test results for display. No working company received a rehearsal posting.

The regression scripts are [expense-payment-rehearsal.sql](../../tests/integration/expense-payment-rehearsal.sql) and [regular-expenses.sql](../../tests/integration/regular-expenses.sql). They require isolated test fixtures. The payment matrix rolls back by default. The committed verification used the explicit retain option only in disposable test databases.
