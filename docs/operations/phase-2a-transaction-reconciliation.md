# Phase 2A | Bangladesh and Malaysia transaction checks

These checks use synthetic transactions in disposable PostgreSQL databases. Each scenario group gets a fresh database and a local API. The BD and MY columns represent independent books, with amounts in each book’s base currency. There is no conversion between them. Totals from separate scenarios must never be added together.

## Test results

Run on 21 December 2026, starting with Bangladesh. Only completed passes are counted. An interrupted run contributes no cases to the totals.

| Test group         |        BD |        MY | Coverage                                                                                                 |
| ------------------ | --------: | --------: | -------------------------------------------------------------------------------------------------------- |
| Settlement         |       9/9 |       9/9 | Split collections and refunds, voucher prints, linked invoices, cheque records, drafts, dashboard trends |
| Allocations        |       2/2 |       2/2 | Concurrent payments, historical balances, replay and rollback                                            |
| Corrections        |       4/4 |       4/4 | Supplier corrections, stale amounts, transfer exclusion and comparative statements                       |
| Receipt submission |       2/2 |       2/2 | Automatic cash, bank and split posting, receipt history                                                  |
| Owner-managed      |       1/1 |       1/1 | Sale through final payment with contra, payment, receive and journal vouchers                            |
| Approval workflow  |       1/1 |       1/1 | Separate approval path for payments, transfers and refunds                                               |
| Service vouchers   |       1/1 |       1/1 | Invoice, credit, settlement and refund                                                                   |
| Payroll            |       1/1 |       1/1 | Preview, changed input, release, duplicate prevention and liabilities                                    |
| **Total**          | **21/21** | **21/21** | **42 country-specific passes**                                                                           |

The first runs exposed two problems in the tests. Payroll now confirms the preview used to calculate the run and checks that changing a bonus requires a new preview. The protected correction test now turns on verification inside its disposable fixture before expecting a denial. The test restores that fixture's original setting. Neither change alters the application's posting rules.

## Refund scenario

| Independent check                                |  Bangladesh (BDT) |    Malaysia (MYR) |
| ------------------------------------------------ | ----------------: | ----------------: |
| Ticket sales before refunds                      |          200.0000 |          200.0000 |
| Collections before refunds                       |          150.0000 |          150.0000 |
| Cash refunded                                    |          110.0000 |          110.0000 |
| Receivable offset by refunds                     |           50.0000 |           50.0000 |
| Supplier cost less credits                       |           40.0000 |           40.0000 |
| Cash on hand / bank                              | 10.0000 / 30.0000 | 10.0000 / 30.0000 |
| Receivable / payable                             |  0.0000 / 40.0000 |  0.0000 / 40.0000 |
| Net profit                                       |            0.0000 |            0.0000 |
| Trial Balance turnover on each side (6 journals) |          770.0000 |          770.0000 |

The remaining payable is intentional. Gross supplier cost is 140.0000 and supplier credits total 100.0000. The cash flow drill-down must return collections of 50 and 100 and payouts of 15 and 95. A later artificial receivables mismatch of 1 must appear in the dashboard without changing the earlier snapshot.

## Owner-managed settlement

A separate 100 sale with cost 80 starts with 20 cash and 40 bank collected on submission. A further 20 comes in and 20 goes to the supplier. A contra, payment, receive and journal voucher follow. The final customer receipt of 20 and supplier payments of 25 and 35 clear both sides. Replaying those same commands must return the original journal IDs.

| Check                                       |    Bangladesh (BDT) |      Malaysia (MYR) |
| ------------------------------------------- | ------------------: | ------------------: |
| Partially paid customer / supplier balances |   20.0000 / 60.0000 |   20.0000 / 60.0000 |
| Final customer / supplier balances          |     0.0000 / 0.0000 |     0.0000 / 0.0000 |
| Final cash on hand / bank                   |     3.4900 / 8.0200 |     3.4900 / 8.0200 |
| Closing cash and bank combined              |             11.5100 |             11.5100 |
| Net profit and unclosed earnings            |             11.5100 |             11.5100 |
| Total debits / credits (11 journals)        | 393.9600 / 393.9600 | 393.9600 / 393.9600 |

**Expected classification warning.** A receive voucher credits the office expense account. Cash Flow keeps its 8.4900 inflow in the total and flags it for classification. Treating that inflow automatically as sales revenue would misstate sales. Cash and profit are equal here because the scenario starts empty and settles all open balances.

## Evidence and scope

- The API and PostgreSQL checks compare debit and credit turnover, open items, ageing, dashboard balances, ticket issuance, receipt history and customer and supplier statements. The tests compare the statement entries with the underlying ledger lines.
- Balance Sheet, Cash Flow, Income & Expense, Trial Balance, Cash Book and Receipts & Payments use the report queries and the application’s reconciliation functions. The tests check cash totals, report pagination, individual cash and bank balances, and whether reading reports changes posting counts.
- Correction and allocation cases exercise competing requests, dated balances, replay and rollback. Internal bank-to-cash transfers must appear in the Cash Book and stay out of external receipts and payments.
- The service invoice scenario includes a credit, a refund and settlement. It checks nine balanced journals and a 540.0000 net credit on the service revenue account.
- Payroll checks use an artificial employee, effective-dated pay, commission, bonus and synthetic deductions. A changed bonus after preview must fail without posting. The confirmed payroll accrual is 3,292.0000. Three payments of 3,237, 30 and 25 settle it in full. Salary and deduction liabilities close at zero.
- Asset and quotation cases cover draft behaviour. Cheque records are tested for duplicate entry and unintended posting. No external payments, airline calls, tax filings, customer emails or deployments were made. These same-currency tests do not certify local tax rules, FX, every screen or PDF rendering.

## Existing data and test limits

Journal-entry and journal-line checksums matched before and after the tests in all four existing MY and BD databases on localhost and Cloudflare staging. Company counts and completed migration counts also matched. Checksums were computed inside read-only transactions and kept outside Git. These checks cover the financial journals. Other application tables were outside the checksum comparison.

Some initial fixture runs stopped without completing. Fresh, sequential retries passed. The counts use the completed test cases only, including the separate targeted BD payroll and MY settlement runs. The root TypeScript check, integration test lint, runner syntax and formatting checks passed. No application or database migration was needed.

Verified test source [d421e72](https://github.com/smtkt3/SERI-MECHAN-ACCOUNTING-SOFTWARE/commit/d421e727b8dd17ea9238151cb525c052826807f5). The underlying application revision was `afb0b70`.

## Repeat from the repository root

Use the built API and packages, Docker Desktop on the local Linux engine, and a shell without service credentials or connection overrides. Run the countries in this order, one group at a time. The runner fails if an expected test is skipped or if the local authentication fixture differs.

```powershell
node tests/browser/password-rehearsal.mjs BDT
if ($LASTEXITCODE) { throw 'Bangladesh checks failed' }
node tests/browser/password-rehearsal.mjs MYR
if ($LASTEXITCODE) { throw 'Malaysia checks failed' }
```
