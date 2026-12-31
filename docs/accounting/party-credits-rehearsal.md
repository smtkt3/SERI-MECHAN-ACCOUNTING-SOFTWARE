# Customer and agent credits · local verification

## Before the first working credit

In each company, finance must select dedicated active posting liability accounts in **Report Settings** for **Customer advances** and **Agent credits**. Use different accounts. Review the company’s receipt and payment authority, return reviewers, open period and branch. The rehearsal did not create accounts or approve policies in working companies.

1. In **Receive payment**, enter the actual tender, including any cash and bank split. The preview separates the remaining due and extra amount. Keep the extra as credit, apply it to an eligible receipt or reserve a return. The receipt and the credit portion commit together.
2. Use **Collections → Customer & Agent Credits → New advance** for money received without a sale. The register shows held, reserved and available amounts by party and branch.
3. Use **Apply** on an existing due or **Use available** on New Receipt. Application reduces the same party’s receivable and the advance liability. It makes no cash movement. The statement shows current credit separately from the dated receivable.
4. Use **Return** for cash, bank or a split. Enter references and reason. The requester can withdraw the reservation. An independent reviewer approves or declines it. A decline or withdrawal releases the reservation. Only record a payout once money has actually been returned outside the app. An expired request must be withdrawn and resubmitted. No bank transfer is initiated by this software.

## Test-only browser reconciliation

The local builds ran in separate Docker test networks with disposable PostgreSQL storage. The Playwright harness checks namespace labels, test network binding and RAM-backed data before login. The browser kept the normal country origins through an isolated proxy. No responses were mocked. Figures below are per company in its own currency.

| Check                                                                  |      Malaysia · MYR |    Bangladesh · BDT |
| ---------------------------------------------------------------------- | ------------------: | ------------------: |
| Receipt due before payment                                             |              260.00 |              260.00 |
| Cash received / bank received                                          |     200.00 / 160.00 |     200.00 / 160.00 |
| Due after payment / excess customer credit                             |       0.00 / 100.00 |       0.00 / 100.00 |
| Agent advance by bank                                                  |              250.00 |              250.00 |
| Customer / agent credit applied                                        |      40.00 / 180.00 |      40.00 / 180.00 |
| Customer return by cash / bank                                         |       20.00 / 40.00 |       20.00 / 40.00 |
| Agent return by bank                                                   |               70.00 |               70.00 |
| Customer / agent receivables outstanding                               |     960.00 / 820.00 |     960.00 / 820.00 |
| Cash / bank at first reconciliation including the initial test receipt |     580.00 / 640.00 |     580.00 / 640.00 |
| Available / reserved / held credits                                    |  0.00 / 0.00 / 0.00 |  0.00 / 0.00 / 0.00 |
| Independent approvals / completed calendar tasks                       |               2 / 2 |               2 / 2 |
| Journals including four initial test journals                          |                  11 |                  11 |
| Total debits / credits                                                 | 7,100.00 / 7,100.00 | 7,100.00 / 7,100.00 |

The receipt, register, dashboard, statement, calendar, collections and daily cash screens were checked. The print button was checked for invoking the browser’s print action. No physical printing or real funds transfers occurred.

The rollback-only database suite in `tests/integration/party-credits-rehearsal.sql` checks replay, reservation protection, wrong-party allocation, maker self-approval, payment before approval, use on a new ticket, liability balances and journal balance. The browser sequence in `tests/browser/party-credits-submit.mjs` uses separate logins for `receive advance apply offset return agentReturn calendar`, `approve` and `pay verify`. Each sequence expects the corresponding synthetic setup. If a step is interrupted, reconcile committed operations before any retry.

## New Receipt and return cancellation

A second browser pass in both editions received a fresh 250.00 agent advance after the first reconciliation. The browser submitted a 70.00 return, withdrew it, submitted a separate 70.00 return, and declined that second request as an independent reviewer. Both tasks were cancelled. No decline or withdrawal created a journal. The full 250.00 was available to use on New Receipt. A 1,000.00 ticket used it once and left 750.00 due. The resulting 14 journals balanced individually and in aggregate at 9,400.00 on each side. Both credit liabilities and reservations were zero.

The initial Bangladesh reviewer sign-in surfaced an error while switching from UI walkthrough to Company records. The correction limits credit queries to Company records and omits automatic complete cash-book requests for staff without ticket cost access. The reviewer then completed a decline with no browser error or cost permission change.

## Final reconciliation on the installed builds

Malaysia build `q0Tf1kLId36xv2LGz0vhX` and Bangladesh build `Qn1AwyrZ9I8klFtxS9yt2` both rejected a reused transfer reference with an explicit warning. Each then accepted a separate 250.00 test advance. On a further 1,000.00 sale the preview and subtotal both showed the applied credit of 250.00 and 750.00 due. The operator submitted the ticket in the browser and the credit register showed no remaining balances.

| Final check                          |        Malaysia · MYR |      Bangladesh · BDT |
| ------------------------------------ | --------------------: | --------------------: |
| Total advances including overpayment |                850.00 |                850.00 |
| Applied to tickets                   |                720.00 |                720.00 |
| Paid back                            |                130.00 |                130.00 |
| Liability balance / reserved amount  |           0.00 / 0.00 |           0.00 / 0.00 |
| Customer / agent receivables         |     960.00 / 2,320.00 |     960.00 / 2,320.00 |
| Cash / bank                          |     580.00 / 1,140.00 |     580.00 / 1,140.00 |
| Journals / out of balance            |                17 / 0 |                17 / 0 |
| Total debits / credits               | 11,700.00 / 11,700.00 | 11,700.00 / 11,700.00 |
| Calendar completed / cancelled       |                 2 / 2 |                 2 / 2 |

One Bangladesh test navigation timed out on a company records read. The isolated API recorded slow database transactions. The ledger still showed the previous 14 journals and three advances before retry. A separate run completed the final browser submission without a timeout. This test does not establish sustained load performance.

The 92 automated checks across 13 web test files passed. Working profiles had zero credit operations, zero new credit rows and zero QA credit agents on the final read-only check. The existing company accounts, books and control mappings were left in place.

## Receipt balances and credit history follow-up

This separate rehearsal used Malaysia build `QqD8Bn1w3lm737xlYFJiQ` and Bangladesh build `KMR7Cr7xCoTnlBftU5Usp`. Each ran against its own disposable PostgreSQL fixture. Run the rollback checks in `tests/integration/party-credits-rehearsal.sql` before the browser script. The query change adds the original voucher ID, account ID and value date to the approved credit register. No prior postings need to be changed.

- In both browsers, a ticket worth 1,000 had 740 applied before the final payment. Of a further 200 cash and 160 bank, 200 cash and 60 bank paid the ticket. The other 100 bank went to customer credit. The receipt showed 1,100 received, 1,000 applied and zero due. The payment preview showed 360 received, 260 applied and 100 added. The register, directory, statement, Due List and credit links were checked.
- A 250 agent advance funded 180 of a separate 1,000 ticket. The screen showed zero new money received on that ticket, 820 outstanding and 70 available. Staff applied 40 of customer credit. Separate reviewers approved the remaining 60 customer and 70 agent returns. Both returns completed and closed their calendar tasks. The original receipt retained the 100 historical credit and displayed zero available.
- Another 250 agent advance paid part of a new 1,000 ticket, leaving 750 due. For each edition, 600 in advances equalled 470 applied plus 130 returned. Both mapped liability accounts and all reservations ended at zero. All 14 journals balanced individually with 9,400 on each side in local currency.

Browser steps used `receive impact advance apply offset agentImpact return agentReturn calendar views`, a separate `approve` session and `pay verify consumed nextAdvance newTicket`. The Bangladesh test encountered a sign-in failure and read timeouts under concurrent local workload. Verified the last committed state before resuming. The sequential runs passed. This does not establish concurrent load performance. The targeted web suite passed 76 tests across 12 files.
