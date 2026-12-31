# Manage Expenses

Use **Expenses → Manage Expenses → New Expense** in an authorised company workspace. In Bangladesh select **Company records**. Amounts use the company's base currency and dates use its local timezone. Select the company-wide view to manage schedules.

## Set up a bill

Choose a starting template or enter a name, category and vendor. Select the account finance wants debited and optionally a default cash or bank account. Choose the staff member responsible for following up. You can save a schedule as a reusable template.

| Example           | Choose     | How to use it                                                                                  |
| ----------------- | ---------- | ---------------------------------------------------------------------------------------------- |
| Office rent       | Fixed      | Enter rent, first due date, frequency and an optional end date.                                |
| Electricity       | Variable   | Use an estimate for the forecast. Enter the actual amount for the cycle before payment.        |
| Printer or filter | Instalment | Use the original first due date, full instalment count and count already paid before tracking. |
| Repair            | One-time   | Set one due date.                                                                              |

Use **Contract, budget, tax and notes** for the reference, monthly budget, security deposit, expiry, advance notice, renewal terms, cost centre and evidence requirement. The SST or VAT reference and deductibility selection are for finance review. They do not calculate tax or submit returns. Set an end date separately to stop recurring bills. Review the schedule before renewing so future dates do not overlap. The reminders use the main Calendar's existing delivery settings. External email requires a configured worker and provider.

## Choose a workspace

| Page                                  | What to do                                                                                                                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expense Dashboard                     | Review outstanding amounts, payments on bills due this month, the previous month, upcoming commitments and bills needing attention. Open a forecast to see its bills. The 7, 30 and 90 day ranges overlap. |
| Manage Expenses                       | Choose an expense type, filter bills, review schedules and start payments. Older One-time Expenses, Bills & Payments and Instalments bookmarks open the corresponding view here.                           |
| Payment Voucher and Supplier payments | Continue using the existing voucher and supplier workflows. Open a scheduled bill first to link its payment.                                                                                               |
| Expense Analysis                      | Compare budgets, confirmed bills, estimates and paid amounts. Review 30-day account coverage and branch shares.                                                                                            |
| Categories & Templates                | Maintain reusable instructions and review the debit accounts used for each category. Saving a template does not create bills. Archiving it preserves schedules already created.                            |

## Find an expense

Select **Expense type** to filter by fixed recurring, variable recurring, one-time or instalment. **New Expense** starts with the selected type. Change it in the editor or start from a template. For one-time expenses you can enter the payee when preparing the voucher.

- Choose a billing month, all dates or a forecast window. Search by name, category, vendor or reference. The five totals follow the date range, type and search. Select a total to see its matching bills.
- **Paid to date** includes partial payments. The **Paid** tab shows settled bills. **Outstanding** shows bills with a balance. **All schedules** includes paused schedules and plans outside the date range.
- Expand the arrow beside a name for payment history. Use the three-dot menu to view a Calendar entry, duplicate a schedule or manage future cycles, subject to permission. Instalment progress includes previously paid instalments.
- In the monthly view, expand **Enter monthly bills** to confirm up to 30 variable bills at once. Untouched estimates stay unconfirmed.
- This tab remembers filter choices for the signed-in user and company when browser storage is available. Search text stays in memory. Choose **Reset filters** to return to the current month.

## Review and pay

1. Select **Regular expenses** in the main Calendar filter, or use the dashboard commitments to open the register. A calendar item opens the linked expense. Use **All schedules** for paused schedules or bills outside the current month.
2. Use **Enter bill** to confirm a variable bill. Adjust this cycle's due date and record a reference. Where private storage is configured, attach a PDF, JPEG or PNG up to 600 KiB.
3. For a confirmed bill, choose **Pay** beside its name or open the bill for review. Set **Pay now** and open the linked Payment Voucher. Verify the date, debit and funding account. Use separate vouchers for cash and bank portions. A pending voucher reserves its amount. Only a posted voucher counts as paid.
4. Use the linked voucher workflow for corrections. Check the outstanding balance before submitting another payment. A posted final portion completes the Calendar task.

**Save & pay now** opens a voucher for review. It only applies to confirmed costs with a payee. A schedule with an evidence requirement needs a reference or an attached bill before recognition or payment. Switching payment methods clears the previous funding account. Cash uses cash in hand or petty cash. Bank, card and auto-debit use a bank settlement account.

To recognise an unpaid expense, open a confirmed bill with no payments or reservations. Choose **Record as an unpaid liability**, select the approved liability account and review the journal. The debit and credit are linked to the bill. Observe company posting and approval rules. A pending recognition blocks payment. When posted, recognition leaves the bill unpaid and the payment voucher debits the linked liability. Always check existing payment and recognition history before making corrections.

**Expense Analysis** shows scheduled amounts, payments, upcoming liquidity needs and branch allocations. Branch percentages are management reporting only. Deposits, down payments, finance charges, payment methods and renewals are information for review. A schedule does not transfer funds, post an accrual or automatically split a financing transaction. Consult the company's approved accounting setup for the appropriate posting.

## Verification

The local browser test in `tests/browser/regular-expenses.mjs` uses an empty expense register, intercepts expense changes and simulates the linked journal and voucher handoffs. It requires the existing local test logins. The PostgreSQL regression in `tests/integration/regular-expenses.sql` requires an isolated, disposable MY or BD local FY2026 fixture with both migrations installed, the existing voucher authority, the database named `postgres`, a local socket and session setting `test.expense_rehearsal` set to `isolated`. It runs in a rolled-back transaction. Keep it off operating databases.
