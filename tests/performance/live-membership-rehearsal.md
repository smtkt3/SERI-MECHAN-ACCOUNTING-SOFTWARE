# Local voucher load and authorization checks

**Release decision – hold.** The previous 1,000-way posting wave committed 549 vouchers. Of its 451 capacity rejections, 217 occurred while waiting for live authorization and 234 while waiting for a voucher slot. See [the previous rehearsal](authorization-rehearsal.md). A passing wave requires real overlap at the API, a successful Super Admin workload during that overlap, correct denials, every expected operation reconciled, and p95 within one second for posting and 300 ms for reads.

## Changes tested

- The database resolver shares intermediate tenant and company joins only within one SQL statement. It still checks the authenticated identity, active memberships, role assignments and branch scope on each invocation. The local API prepares frequent workspace policy SQL shapes on eligible direct connections, with fresh parameters and transaction-local scope. No decision or user data is cached.
- Two disposable PostgreSQL comparisons returned identical aggregate fingerprints across 520 identities per run. Median elapsed time for a pass went from 1,482 to 931 ms in the first comparison, and from 892 to 710 ms with branch and missing-identity checks. One updated pass took 1,449 ms. These are isolated query timings, not a throughput guarantee. The 500-actor scope checks also exercised wrong subjects, cross-company requests, ungranted permissions and switched scopes.
- Targeted checks passed for the API build, 29 API tests, 14 database tests, 10 rehearsal and SQL checks, and lint on the changed API files. The staged build and migration were exercised on disposable data only. No migration or restart was applied to the installed applications.

## Test design

Each edition had a fresh isolated PostgreSQL fixture with 250 synthetic agencies and 5,000 synthetic profiles. The two generators used 500 distinct signed-in users per edition and one API replica per edition. The Super Admin fixture used a separate synthetic operator with four concurrent views, 40 reads and three denial probes per main wave. The count of 1,000 refers to the two accounting APIs together. No installed company or customer login was used.

The warm-up sends 25 split payments or receipts per edition. The full posting wave sends 500 per edition, then checks reads. The mixed wave sends 25 posts and 475 reads per edition. Deadlines for the lookup and voucher queues stayed at 6 and 12 seconds. Timed-out financial requests were never retried. Reconciliation uses the original operation IDs, company, journal entries, cash and bank lines, and authorization counts after the queues drain.

These trials used a shared Windows desktop with Docker Desktop. Other CPU and memory activity varied between waves. The seven-connection profile enabled database profiling and allowed PostgreSQL additional CPU affinity. The six-connection profile used the existing desktop split. Prepared connections spread unprivileged health probes before the common start, keeping the same four-second probe timeout and simultaneous business dispatch. All results include failed requests.

## Measured results

A voucher is counted as posted only when the corresponding journal is present. HTTP counts appear separately to expose uncertain responses. Mixed waves request 50 posts and 950 reads. Posting waves also make 1,000 follow-up reads.

| Trial                      | Wave    | Server peak | HTTP success | Posted |  Reads OK |     Admin OK | Post p95 MY / BD (ms) |
| -------------------------- | ------- | ----------: | -----------: | -----: | --------: | -----------: | --------------------: |
| Seven, profiled            | Posting |         891 |      39/1000 |     39 |  533/1000 |        40/40 |         25075 / 24825 |
| Seven, profiled            | Mixed   |        1000 |        50/50 |     50 |   912/950 |        40/40 |           6771 / 7890 |
| Six                        | Posting |         985 |     259/1000 |    259 | 1000/1000 |        40/40 |         23404 / 23996 |
| Six                        | Mixed   |         477 |        50/50 |     50 |   950/950 |        40/40 |         11025 / 10747 |
| Six, prepared connections  | Posting |        1000 |     407/1000 |    407 | 1000/1000 |        40/40 |         18552 / 18710 |
| Six, prepared connections  | Mixed   |        1000 |        50/50 |     50 |   950/950 | Setup failed |           2176 / 2349 |
| Six, prepared and profiled | Posting |         999 |     314/1000 |    314 | 1000/1000 |        40/40 |         17616 / 17915 |

### Ledger checks, including warmup

| Trial                      | Currency | Posted / planned | Unique numbers | Authorizations | Lines |     Debits |    Credits | Mismatches |
| -------------------------- | -------- | ---------------: | -------------: | -------------: | ----: | ---------: | ---------: | ---------: |
| Seven, profiled            | MYR      |           74/550 |             74 |             74 |   222 | 11539.7400 | 11539.7400 |          0 |
| Seven, profiled            | BDT      |           65/550 |             65 |             65 |   195 |  9948.6500 |  9948.6500 |          0 |
| Six                        | MYR      |          155/550 |            155 |            155 |   465 | 39162.5500 | 39162.5500 |          0 |
| Six                        | BDT      |          154/550 |            154 |            154 |   462 | 47900.5400 | 47900.5400 |          0 |
| Six, prepared connections  | MYR      |          253/550 |            253 |            253 |   759 | 61930.5300 | 61930.5300 |          0 |
| Six, prepared connections  | BDT      |          254/550 |            254 |            254 |   762 | 63684.5400 | 63684.5400 |          0 |
| Six, prepared and profiled | MYR      |          190/525 |            190 |            190 |   570 | 56097.9000 | 56097.9000 |          0 |
| Six, prepared and profiled | BDT      |          174/525 |            174 |            174 |   522 | 50342.7400 | 50342.7400 |          0 |

### Dispatch and response checks

| Trial                      | Wave    | Sent within (ms) | Late or failed preflights | Confirmed MY / BD | Read p95 MY / BD (ms) | Admin p95 (ms) | Admin during full overlap |
| -------------------------- | ------- | ---------------: | ------------------------: | ----------------: | --------------------: | -------------: | ------------------------- |
| Seven, profiled            | Posting |              456 |                       185 |           24 / 15 |         10288 / 12263 |            668 | No full overlap           |
| Seven, profiled            | Mixed   |              502 |                         0 |           25 / 25 |           7026 / 7730 |            615 | No                        |
| Six                        | Posting |              556 |                       433 |         130 / 129 |           4340 / 2785 |           1298 | No full overlap           |
| Six                        | Mixed   |             4127 |                       987 |           25 / 25 |         10716 / 10152 |            874 | No full overlap           |
| Six, prepared connections  | Posting |               23 |                         0 |         203 / 204 |           3985 / 4062 |            290 | No                        |
| Six, prepared connections  | Mixed   |               63 |                         0 |           25 / 25 |           2325 / 2477 |    Unavailable | No                        |
| Six, prepared and profiled | Posting |              160 |                         0 |         165 / 149 |           3006 / 3591 |            495 | No full overlap           |

## What the numbers show

1. Expanding the pool and overlapping database and generator CPUs on this desktop did not resolve the queue problem. The first trial had 467 failed follow-up reads. Lookup rejection counters include reads and denial probes, so subtracting every lookup rejection from voucher attempts would misstate the cause.
2. The unprofiled six-connection trial lost all 50 warm-up postings, including 11 transport failures. Its warm-up denial probes returned 429 instead of the required 403. No warm-up journal appeared in the ledger. The main wave had exactly 506 lookup rejections and 235 voucher rejections across the two editions.
3. Preparing connections eliminated the preflight errors in the third trial. The 1,000 requests were dispatched in 23 ms, and all overlapped on the server. The APIs rejected 35 at lookup and 558 at voucher admission. All 407 confirmed operations reconciled and both cross-company probes returned 403. The separate admin reader completed 40 calls within the posting wave at 290 ms p95. Its sampling interval missed the instant of full overlap. During the mixed wave both accounting editions succeeded on every request but missed their latency targets, and the admin fixture failed to initialize. The combined test therefore failed.
4. The final profiled posting-only rerun had zero late preflights. Of 1,000 submissions, 314 were committed, 685 returned 429 and one Bangladesh request failed in transport. The server recorded 999 requests. No extra operation was found. Lookup admission had 675 rejections and voucher admission had 10. This change in the bottleneck from the third trial means the results do not support a fixed queue-size adjustment.
5. In the final trial PostgreSQL recorded 4,148 MY and 3,864 BD calls to `platform.resolve_user_memberships`, with 18.7 and 17.4 seconds of accumulated self time, respectively. The profiler counts calls across warm-up, reads and posting, and counters may lag the ledger. These totals are across concurrent connections. The membership function was the largest measured function by self time. It is used during request authorization and repeatedly inside the voucher transaction. Permissions were evaluated on every invocation.

### Financial result

The third trial was the only posting wave here with 1,000 requests simultaneously in flight. Its 101 MY payments and 102 MY receipts balanced at MYR 56,090.03 per side. The 102 BD payments and 102 BD receipts balanced at BDT 57,844.04 per side. Across all trials, including warm-ups and mixed traffic, 1,319 committed demo journals had matching authorization counts, distinct company-scoped numbers and three lines each. No unexpected or duplicate commit, incorrect posting or unrelated ticket mutation was detected. No value was aggregated across currencies. All accounting fixtures were removed.

## Operating decision

Keep the release on hold. Do not increase production quotas or automatically resubmit failed vouchers on the strength of these results. The observed response times exceed the existing budgets. A larger connection pool alone did not fix the problem. The next comparison needs stable CPU and memory allocations for the load generators, APIs, PostgreSQL and admin runner and separate timing of live membership checks and the voucher transaction. Retain the existing access checks, admission deadlines and ledger reconciliation.

The [machine-readable results](live-membership-rehearsal.json) contain the commands, per-stage HTTP statuses, admission counters, active request counts, timing and reconciliation totals. Stage 1 is warm-up, stage 5 is the posting burst and stage 7 is mixed traffic. Commands assume a built API, database package, Super Admin fixture and test images as described in the [capacity notes](scale-results.md). Run only the fresh synthetic mode. Success of fixture cleanup and balanced journals does not make a capacity failure a pass.
