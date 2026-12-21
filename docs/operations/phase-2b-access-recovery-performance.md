# Phase 2B — access, recovery and performance

21 December 2026 · Bangladesh (BDT, Dhaka) followed by Malaysia (MYR, Kuala Lumpur)

The country runs used local HTTP requests to the built ERP API, a synthetic identity provider and fresh PostgreSQL 17 databases. Each country used independent companies for the section, branch and volume checks. All postings went through the normal accounting paths. No sample entries, permission changes, test accounts or restores went into an installed company.

## Result

All 32 selected integration cases passed. The 22 shared cases ran once across the common application and database code. Five additional cases ran independently for each country. This update changes tests and documentation only. The new tests are in `f11d994`. TypeScript, ESLint and formatting checks passed.

| Checks                           | Passed | Coverage                                                                                                                            |
| -------------------------------- | -----: | ----------------------------------------------------------------------------------------------------------------------------------- |
| Bangladesh                       |    5/5 | Staff access, branch movement and recovery, rollback, allocation, larger report                                                     |
| Malaysia                         |    5/5 | Same checks, repeated on the MY profile                                                                                             |
| Shared sign-in and authorisation |  11/11 | Token checks, MFA enforcement, auditor role, guarded routes, suspension and invitation lifecycle                                    |
| Shared PostgreSQL controls       |    7/7 | Migration replay and schema consistency, runtime grants, tenant boundaries, transactions, connection reuse and concurrent isolation |
| Shared administrator safeguards  |    4/4 | Verified identities, invitations, scoped revocation, concurrent changes to the last administrator                                   |

## What changed when staff moved

One staff member prepared a sale in each of two branches. Both sales were posted through the approval workflow before branch assignment. An administrator assigned that user to the first branch, moved them to the second, then removed the assignment. The same staff session stayed open. The amounts below are in each company's base currency.

| View                                   | Receipts | Sales and receivables | Payables | Period debit | Period credit |
| -------------------------------------- | -------: | --------------------: | -------: | -----------: | ------------: |
| Staff assigned to first branch         |        1 |              100.0000 |  70.0000 |     170.0000 |      170.0000 |
| Same staff reassigned to second branch |        1 |              220.0000 | 160.0000 |     380.0000 |      380.0000 |
| Owner across both branches             |        2 |              320.0000 | 230.0000 |     550.0000 |      550.0000 |

- The register, dashboard and trial balance followed the assignment. Direct reads of the other receipt returned 403 in both directions. Selecting an unassigned branch was denied. A stale update to branch access returned 409.
- After removal, the staff member could no longer see either receipt. The owner retained both. A finance colleague without sales supervision could not list another preparer's sales.
- Separate permission checks covered section access, view-only controls, cost visibility, denied payment creation, separate financial statement and cash flow permissions, expired access, stale updates and audit history.

## Backup and recovery

Each country used a consistent read-only snapshot of its two-sale fixture after the branch transfer. PostgreSQL exported the 12 ERP schemas and migration history to memory. A new PostgreSQL cluster, with its own freshly bootstrapped roles, restored the snapshot. The comparison checked sorted row digests and counts for all 123 tables including migration history, 113 completed migrations and database definitions including policies, grants and indexes.

| Measured stage                             |       BD |       MY |
| ------------------------------------------ | -------: | -------: |
| Dump and baseline checks                   |  2.651 s |  3.993 s |
| Start target, initialise roles and restore | 15.792 s | 64.854 s |
| Compare and verify access                  |  1.004 s |  1.280 s |

Starting the empty target alone took 11.397 s for BD and 60.221 s for MY. These times include local Docker overhead. The restore never replaced the source database.

In both recovered copies, the application role had neither superuser nor row-security bypass privileges. Without a company context it saw no journals. With the reassigned staff context, it saw exactly the second receipt through the register, and 380.0000 each in debits and credits. Direct access to the private ticket table remained denied.

## Performance under simultaneous reads

One warm-up round preceded 20 measured rounds with four concurrent API calls per round. Each call verified its expected receipt or totals. The 80 calls took 7.306 s in BD and 8.378 s in MY. All 160 returned the expected data. Times include local HTTP, response processing and assertions. Each cell shows median / 95th percentile / maximum, in milliseconds, using nearest ranks.

| View                           |              BD |              MY |
| ------------------------------ | --------------: | --------------: |
| Staff dashboard, second branch | 334 / 548 / 744 | 350 / 864 / 923 |
| Owner dashboard, both branches | 165 / 281 / 451 | 225 / 648 / 744 |
| Owner register, first branch   | 153 / 360 / 438 | 170 / 510 / 716 |
| Staff trial balance            |  96 / 142 / 378 | 105 / 387 / 712 |

The staff dashboard had the highest measured 95th percentile in both runs. Recheck its branch filtering and query timings under representative load before optimising. The runs were sequential and local resource availability varied.

## Larger balance lists

In a separate fixture for each country, the rollback and allocation cases established the opening test data. The ranking test added 102 sales in batches of up to four, bringing the dashboard to 103 debtors and 18 suppliers. The displayed lists had 100 receivables and 15 payables. The full totals still matched 1,200.0000 receivable and 954.0000 payable in each base currency. Stale continuations were rejected after changes. The populated dashboard took 183.53 ms in BD and 257.32 ms in MY for one measured API read each.

Some initial BD test database launches stopped during migration setup, before assertions ran. Fresh, serial runs completed. During development, the recovery check also confirmed that raw receipt table reads were denied. The final test asserts that restriction and reads through the supported sales register function.

## Scope and limitations

- The checks exercise the local API and database with synthetic identities. They do not certify hosted sign-in, email, Cloudflare, browser behaviour or every screen and role combination.
- The backup exercise covers ERP PostgreSQL content and migration metadata. It excludes external identities, object storage, secrets and host configuration. A complete recovery drill with encrypted off-machine storage and agreed recovery targets is still needed before relying on the hosted system.
- The samples measure correctness and response times on one development PC. They cannot establish production capacity or a service guarantee. Use a larger representative database and a sustained concurrency test on the eventual host before choosing capacity.
- The installed MY and BD development and staging databases were checked read-only before and after. Company and applied migration counts, journal header and line counts and the journal content fingerprints matched on all four. This check covers those records only.

## Repeat on an isolated development PC

Use the matching built API and packages, local Docker Desktop and a fresh PowerShell session. Run from the repository root with no credentials, test overrides or connection URLs set. Never point these tests at a configured company. Run each filter in its own Vitest process because the section and branch exercises change their own fixture's access rules. Other scenarios in the ticketing file are intentionally excluded.

```powershell
$ErrorActionPreference = 'Stop'
if ((docker context show) -ne 'desktop-linux' -or
    (Get-ChildItem Env: | Where-Object Name -Match '^(ERP_|SUPABASE_|DOCKER_HOST$|DOCKER_CONTEXT$|.*DATABASE_URL$|TESTCONTAINERS_.*OVERRIDE$|DOTENV_CONFIG_PATH$)')) {
  throw 'A clean local Docker environment is required'
}
function Invoke-RehearsalCase([string]$Filter, [int]$Expected) {
  $output = corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/phase08-ticketing.integration.test.ts --maxWorkers=1 --reporter=verbose -t $Filter
  $output | Where-Object { $_ -match 'BRANCH_PERFORMANCE|COUNTRY_RECOVERY|phase08-ticket-dashboard|Tests\s+' }
  if ($LASTEXITCODE -or !($output -match "Tests\s+$Expected passed")) { throw "Check $Filter" }
}
$env:NO_COLOR = '1'
foreach ($country in 'BDT','MYR') {
  try {
    $env:ERP_TEST_CURRENCY_REHEARSAL = $country
    Invoke-RehearsalCase 'restricts a company member by section' 1
    try {
      $env:ERP_LOCAL_AUTHENTICATOR = '1'
      $env:ERP_TEST_BRANCH_RECOVERY = '1'
      Invoke-RehearsalCase 'isolates two populated branches' 1
    } finally {
      Remove-Item Env:ERP_LOCAL_AUTHENTICATOR,Env:ERP_TEST_BRANCH_RECOVERY -ErrorAction SilentlyContinue
    }
    Invoke-RehearsalCase 'preserves exact idempotent outcomes and rolls back after source and engine writes|splits allocations across documents, serialises competing payments and keeps historical balances|ranks a populated subledger without truncating totals and invalidates stale continuations' 3
  } finally {
    Remove-Item Env:ERP_TEST_CURRENCY_REHEARSAL
  }
}
foreach ($pair in 'phase03-iam-security phase03-api-e2e','phase02-database-security phase03a-security-remediation') {
  $files = $pair.Split(' ') | ForEach-Object { "tests/integration/$($_).integration.test.ts" }
  corepack pnpm exec vitest run --config vitest.integration.config.mts $files --maxWorkers=1
  if ($LASTEXITCODE) { throw "Check $pair" }
}
```
