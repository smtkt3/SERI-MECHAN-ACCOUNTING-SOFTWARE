# Malaysia, Bangladesh and Super Admin capacity rehearsal

This test runs on disposable database copies, separate from the services at 4866, 4867 and 4868. It exercises the real NestJS API, PostgreSQL permissions and accounting engine. It does not authorize production rollout.

## What was exercised

- Two independent network-isolated PostgreSQL 17.12 instances, one per edition. Each had 250 synthetic agencies, 5,000 staff profiles, a verified runtime role and two API processes. One agency received 13 of the 500 active identities at peak. The two databases together represent 500 businesses. This is a split deployment test. It does not measure the load on a single pooled database shared across both editions.
- Each country used 25 k6 workers with batches of up to 20 distinct signed users. Peak was 500 requests from each country. Timing uses the start of each batch and coarse response Date headers. Every submission used its own operation key. Odd IDs received money and even IDs paid money using a single three-line voucher split across cash and bank. The later paced stage used new operations spread over 150 seconds.
- Each staff identity also fetched its permissions. A separate negative request per stage requested another agency. Only HTTP 403 counts as a verified refusal. A timeout does not establish isolation. The local issuer supplied valid synthetic tokens and the per-IP rate budget was raised in the disposable API only. The test does not simulate 1,000 browser logins, hosted subscription checks, or live Supabase Auth.
- The reconciliation reconstructs amounts independently in SQL. It checks actor, agency, currency, debit, credit, each account movement, authorization, journal number within company, audit actions and outbox event. A missing operation is a requested voucher with no matching authorization. The count alone does not establish why a submission failed. Each edition must pass independently. Never repeat a payment solely because a response is missing.
- The owner console was tested separately with generated sessions and requests. Its performance page shows bounded samples for one process. The local demo evidence file contains aggregate counts only. This exercise does not access subscriber records or verify the live administrator control plane under load.

## Results

**Release decision — hold.** A single rejected, missing, mismatched or uncertain posting fails the target. Neither these numbers nor configured replica counts establish a safe production user limit. Both runs used a shared development computer under varying background load. The figures are operational observations. This was not a controlled comparison of individual changes. Timings include failed requests. Busy means HTTP 429. Other failures include timeouts.

### Combined transaction context · four connections per replica

Peak dispatch window 69 ms. The request batches overlapped.

| Edition | Mode  | Users | Attempts | Confirmed | Ledger | Busy | Other failures | Post p95 ms | Read p95 ms | Read errors | Other agency |
| ------- | ----- | ----: | -------: | --------: | -----: | ---: | -------------: | ----------: | ----------: | ----------: | ------------ |
| MY      | burst |    25 |       25 |         4 |      4 |   20 |              1 |       29589 |        8715 |           7 | 403          |
| BD      | burst |    25 |       25 |         2 |      2 |   21 |              2 |       29651 |       12240 |           8 | 403          |
| MY      | burst |    50 |       50 |        31 |     31 |   19 |              0 |       21591 |        2625 |           0 | 403          |
| BD      | burst |    50 |       50 |        35 |     35 |   15 |              0 |       23390 |         968 |           0 | 403          |
| MY      | burst |   125 |      125 |         0 |      2 |   85 |             40 |       41676 |       20085 |          83 | 403          |
| BD      | burst |   125 |      125 |         0 |     20 |   32 |             93 |       52440 |       19715 |          85 | 403          |
| MY      | burst |   250 |      250 |       131 |    131 |  119 |              0 |       16938 |         297 |           0 | 403          |
| BD      | burst |   250 |      250 |       169 |    169 |   81 |              0 |       15601 |         227 |           0 | 403          |
| MY      | burst |   500 |      500 |       191 |    191 |  309 |              0 |       19065 |        3325 |           0 | 403          |
| MY      | paced |   500 |      500 |       500 |    500 |    0 |              0 |         921 |          53 |           0 | 403          |
| BD      | burst |   500 |      500 |       251 |    251 |  249 |              0 |       18395 |        2914 |           0 | 403          |
| BD      | paced |   500 |      500 |       500 |    500 |    0 |              0 |        1285 |          40 |           0 | 403          |

- MY recorded 859 of 1450 requested journals, 2577 lines, 591 absent and 0 mismatched. Posted totals balanced and scoped journal numbers were unique.
- BD recorded 977 of 1450 requested journals, 2931 lines, 473 absent and 0 mismatched. Posted totals balanced and scoped journal numbers were unique.

### Baseline · eight connections per replica

Peak dispatch window 102 ms. The request batches overlapped.

| Edition | Mode  | Users | Attempts | Confirmed | Ledger | Busy | Other failures | Post p95 ms | Read p95 ms | Read errors | Other agency |
| ------- | ----- | ----: | -------: | --------: | -----: | ---: | -------------: | ----------: | ----------: | ----------: | ------------ |
| MY      | burst |    25 |       25 |         7 |      7 |   18 |              0 |       29985 |       10286 |           0 | 403          |
| BD      | burst |    25 |       25 |         7 |      7 |   17 |              1 |       30193 |        8230 |           2 | 403          |
| MY      | burst |    50 |       50 |        49 |     49 |    0 |              1 |       20147 |         681 |           0 | 403          |
| BD      | burst |    50 |       50 |        50 |     50 |    0 |              0 |       20423 |         416 |           0 | 403          |
| MY      | burst |   125 |      125 |        51 |     51 |   74 |              0 |       18748 |        1266 |           0 | 403          |
| BD      | burst |   125 |      125 |        61 |     61 |   64 |              0 |       19706 |        1397 |           0 | 403          |
| MY      | burst |   250 |      250 |        73 |     73 |  177 |              0 |       30140 |        6838 |           3 | 403          |
| BD      | burst |   250 |      250 |        68 |     68 |  182 |              0 |       30784 |        8446 |          14 | 403          |
| MY      | burst |   500 |      500 |         0 |      0 |   89 |            411 |       42306 |       22203 |         500 | Unconfirmed  |
| MY      | paced |   500 |      500 |       473 |    473 |   20 |              7 |       18550 |        4720 |           1 | 403          |
| BD      | burst |   500 |      500 |         0 |      0 |  154 |            346 |       42991 |       22251 |         500 | Unconfirmed  |
| BD      | paced |   500 |      500 |       473 |    473 |   20 |              7 |       15842 |        2234 |           0 | 403          |

- MY recorded 653 of 1450 requested journals, 1959 lines, 797 absent and 0 mismatched. Posted totals balanced and scoped journal numbers were unique.
- BD recorded 659 of 1450 requested journals, 1977 lines, 791 absent and 0 mismatched. Posted totals balanced and scoped journal numbers were unique.

## Mixed traffic and recovery

Using the same staged packages and four database connections per replica, the separate `--scale --mixed` run started with 25 writes per edition. All 50 committed and reconciled. The next stage attempted 50 writes and 950 permission reads from distinct identities. It recorded only one posting and ten successful reads. The posting was in Bangladesh. Both cross-agency checks timed out. The load generator spread the batches across 31,076 ms, so this failed run cannot establish 1,000-user overlap. All 51 committed journals in that run matched and balanced. Do not use that test to size a production host.

In the combined-scope run, 22 journals from the 250-user stage were present without success responses. Two were in Malaysia and 20 in Bangladesh. The 1,000-user write burst had 442 confirmations and matching journals. The remaining 558 requests returned HTTP 429. Across all six stages 1,836 distinct journals matched 5,508 lines. No discrepancy in the committed amounts was found. The paced workload recorded 1,000 confirmations for 1,000 journals. Its Bangladesh posting p95 of 1,285 ms missed the 1,000 ms budget.

The process samples reached roughly 6 seconds waiting for membership lookups and 12 seconds for voucher admission. Even the identical cold 50-user check varied sharply between runs. Other processes shared the CPU and memory with the load generator, so the two pool sizes cannot be ranked from this test alone.

After the rehearsal, the UI recovery helper was tightened. An immediate absence following an ambiguous response retains the original key. A subsequent operator check looks up the same operation even after an edit. This is an in-memory guard while the form is open. It is unit tested and still needs end-to-end testing across disconnects, forced reloads and different replicas. A new voucher with a fresh key is not a safe retry.

## Implementation and remaining work

1. Each API limits simultaneous direct voucher operations per verified company and rotates eligible companies. Waiting jobs hold no database connection. Authentication lookups use a separate bounded lane per verified subject. There is no durable queue for money. Cancellation before admission and ambiguous commits must remain distinct. The client blocks duplicate clicks and checks status with the original operation key. Database idempotency and locking still arbitrate across replicas.
2. Company context is set within a single parameterized transaction-local statement before business queries. New membership and workflow indexes were applied only in disposable databases. Measure large ledger query plans, search, trial balance and month-end work on a realistic historical dataset before claiming those budgets.
3. The accounting frontend staggers chat and notification refreshes while retaining the existing identity, authorization, branch and company boundaries on reference queries. Posting and permissions remain authoritative. Check cold browser navigation separately.
4. The pool preflight budgets worker and admin headroom separately from API replica capacity. Multiple web instances require shared sessions. The existing isolated Redis session suite covers the accounting web profile. The admin console remains single-process. The preflight recommends changes only. No autoscaler, extra hosted capacity, background export work or new infrastructure is activated.
5. Owner-only performance summaries report recent activity, waiting requests, response latency and failures. Time spent in a transaction is a usage signal only. No supplier unit costs or subscription changes are assumed.
6. The local load gate fails on missing or incorrect postings, incomplete acknowledgements or permission reads, inconclusive tenant checks, missing overlap, posting p95 above 1 second, or permission p95 above 300 ms. Search and trial balance targets of 500 ms and 3 seconds still require separate measurements. No hosted capacity claim follows from a workstation run.

## Repeat safely

Use the existing Docker Desktop demo installations and the build tools pinned in this repository. The runner verifies demo identities before exporting, refuses unexpected profiles and removes its own labeled test resources. Keep logs local and out of source control. Never point the harness at a subscriber or HQ database.

```powershell
pnpm --filter @erp/config build
Get-Content tests/performance/scale-profile.demo.json -Raw | node tests/performance/scale-preflight.mjs
```

The example profile and sample windows are fictional. Budget once per shared database including every API that connects to it. A recommendation never provisions anything. Check the compiled contracts, API and database package against the desired source. Set SM_SCALE_DIST and SM_SCALE_DATABASE to the corresponding compiled directories if using staged output. The fixture also needs the local seri-qa-api:access-20261214 image and grafana/k6:1.4.2.

```powershell
$log = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting/Expense-workspace-01/signin-concurrency/scale-local.log'
node tests/performance/local-money-load.mjs --scale *> $log
$gate = $LASTEXITCODE
node tests/performance/scale-report.mjs scale-local.log
if ($LASTEXITCODE -or $gate) { throw 'Rehearsal did not pass. Inspect the sanitized evidence.' }
```

Do not promote an overloaded build. Rehearse on dedicated isolated infrastructure with separate load generators and observe CPU, checkout delays, queue duration and PostgreSQL execution plans. Test multiple subscribers on the intended shared topology with workers, browser logins and ordinary rate limits enabled. Include hot agencies, overlapping roles, retry checks, a long soak and recovery after a replica stops. Keep test data synthetic.
