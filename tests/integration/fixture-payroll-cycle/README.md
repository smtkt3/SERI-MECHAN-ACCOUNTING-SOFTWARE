# Local MY and BD payroll checks

These fixtures exercise the payroll database functions and the SQL behind the
financial reports in isolated PostgreSQL restores. They never call a bank.
The sample view in the synthetic workspace reads only the saved JSON result.

## Running the checks

Use the local 2026 synthetic MY and BD databases with empty payroll, an open
posting date, and the dedicated payroll accounts. Use offline **copies**,
each with a separate volume, no network, and the Docker label
`task=payroll-local-verification`. The runner accepts only the following
container names and requires local `psql` access inside each test container.

| Container        | Database            | Company     | Branch |
| ---------------- | ------------------- | ----------- | ------ |
| payroll-check-my | erp_phase07_browser | ALPHA-MY-HQ | KUL-HQ |
| payroll-check-bd | seri_bd_development | BD-DAC      | DAC    |

Build the API in this checkout first so the runner can load the compiled
report queries. From the repository root, run
`node tests/integration/fixture-payroll-cycle/run.cjs --check`.
Omit `--check` to inspect the generated fictional results. Review any difference
against the ledger before changing the snapshot.

The runner sends one transaction per test database. It uses different local
identities for preparation, approval and release. The test verifies the
salary and advance postings with runtime permissions, then rolls back.
Calendar periods are September through November 2026. Posting uses the open
local test date. BD simulates elapsed instalment months after checking the
initial schedule so the advance journals can retain their actual dates.
These fixtures contain fixed example contributions, zero commissions and no
statutory rate schedules.

## Coverage

- Two employees, paid and unpaid leave, overtime, bonus and allowance.
- Cash and bank advances, partial early repayment, automatic deductions,
  payroll approval, all payouts and the following month's zero recovery.
- Idempotent retries, duplicate payroll rejection, excess repayment rejection.
- Branch and company balances, payslips, payroll totals, Cash Book, Receipts
  and Payments, Income and Expense, Balance Sheet, Cash Flow and Trial Balance.
- Reconciliation against the pre-run baseline at accrual and after settlement.
  All payroll journals must balance before rollback.

Actual bank reconciliation, payment provider integration and statutory rate
validation are outside this rehearsal.
