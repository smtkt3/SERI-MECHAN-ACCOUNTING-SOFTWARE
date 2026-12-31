# Voucher and authorization capacity rehearsal

## Release decision

**Hold for 1,000 simultaneous users.** Only an actual 1,000-request overlap counts. The test also requires every expected operation to match its own authorized journal, every cross-company probe to be denied, and the admin traffic to overlap and complete successfully. The existing response budgets are 1,000 ms for posting and 300 ms for reading at p95.

## Scope

- Fresh, network-isolated PostgreSQL 17.12 fixtures for MYR and BDT. Each edition has 250 synthetic agencies, 5,000 generated staff profiles, and 500 distinct signed-in identities in a full wave. The synthetic Super Admin fixture uses one operator with four concurrent views and three denial probes per wave. This is an API test, not 1,000 browser sessions or 1,000 platform owners.
- Stage 1 warms each edition with 25 posts. Stage 5 requests 500 posts per edition plus follow-up reads. Stage 7 mixes 25 posts and 475 reads per edition. Each post uses one payment or receipt with cash and bank lines. Operation IDs are matched against committed records after draining the queues. No financial request is retried.
- The API uses the staged build with bounded slot sharing. Each queue retains at least one permit, all existing per-company limits and the 6 s lookup and 12 s voucher queue deadlines. PostgreSQL reuses the statement plans of three existing functions in the first two trials and four in subsequent trials (including the journal effect JSON projection). The queries are evaluated for each invocation. No permission data, decision or balance is shared between users.
- Local desktop only. Background builds, other tests and Windows memory pressure can change timings considerably. The trials are diagnostics, not controlled hardware benchmarks. No change was applied to the installed databases or the running apps on 4866, 4867 and 4868.

## Measured results

A voucher is counted as posted only when the corresponding journal is present. HTTP counts appear separately to expose uncertain responses. Mixed waves request 50 posts and 950 reads. Posting waves also make 1,000 follow-up reads.

| Trial             | Wave    | Server peak | HTTP success | Posted |  Reads OK |     Admin OK | Post p95 MY / BD (ms) |
| ----------------- | ------- | ----------: | -----------: | -----: | --------: | -----------: | --------------------: |
| Dual profiled     | Posting |         780 |     185/1000 |    252 |  859/1000 |        22/40 |         60973 / 34776 |
| Dual profiled     | Mixed   |         225 |         0/50 |     23 |     0/950 | Setup failed |         45329 / 50449 |
| Single profiled   | Posting |        1000 |     549/1000 |    549 | 1000/1000 |        40/40 |         18050 / 17980 |
| Single profiled   | Mixed   |         700 |        50/50 |     50 |   950/950 | Setup failed |           6437 / 8342 |
| Single unprofiled | Posting |         957 |     583/1000 |    583 |  980/1000 |        38/40 |         18861 / 22870 |
| Single unprofiled | Mixed   |        1000 |        50/50 |     50 |   950/950 | Setup failed |           3141 / 3410 |
| Mixed only        | Mixed   |        1000 |        49/50 |     49 |   708/950 |        40/40 |           6164 / 7578 |

### Ledger checks, including warmup

| Trial             | Currency | Posted / planned | Unique numbers | Authorizations | Lines |     Debits |    Credits | Mismatches |
| ----------------- | -------- | ---------------: | -------------: | -------------: | ----: | ---------: | ---------: | ---------: |
| Dual profiled     | MYR      |          129/550 |            129 |            129 |   387 | 40557.2900 | 40557.2900 |          0 |
| Dual profiled     | BDT      |          148/550 |            148 |            148 |   444 | 41709.4800 | 41709.4800 |          0 |
| Single profiled   | MYR      |          323/550 |            323 |            323 |   969 | 87592.2300 | 87592.2300 |          0 |
| Single profiled   | BDT      |          326/550 |            326 |            326 |   978 | 86787.2600 | 86787.2600 |          0 |
| Single unprofiled | MYR      |          341/550 |            341 |            341 |  1023 | 87820.4100 | 87820.4100 |          0 |
| Single unprofiled | BDT      |          342/550 |            342 |            342 |  1026 | 92265.4200 | 92265.4200 |          0 |
| Mixed only        | MYR      |            50/50 |             50 |             50 |   150 |  5840.5000 |  5840.5000 |          0 |
| Mixed only        | BDT      |            49/50 |             49 |             49 |   147 |  5711.4900 |  5711.4900 |          0 |

### Findings

- Trial 1 used two API processes per edition with four connections each. The desktop experienced severe memory pressure during overlapping workloads. The server observed 780 concurrent posting requests at peak. Across all waves the ledger held 92 more journals than HTTP success responses. The busy response and a lost response have different meanings. Always reconcile lost responses by operation ID before resubmission.
- Trial 2 used a single process and six connections per edition. The 59 ms posting dispatch reached 1,000 requests in flight alongside Super Admin. The prior synchronized trial had 477 confirmations. Here, 549 requests posted and 451 received 429. Authorization queue waits accounted for 217 rejections and voucher waits for 234. Every confirmed posting matched the ledger. Super Admin completed all 40 reads at 221 ms p95 and denied three out-of-scope probes. Its second fixture failed during setup. Mixed preflight also reported 840 failed warm-up requests. The 700-request mixed peak is not a pass.
- Live membership resolution remained the largest measured database cost. All permission decisions still run on each call. The test explicitly checks actor, action, company, missing gateway context and scope changes with warmed plans. No changes to the SQL of the checks, grant model or posting decisions.

- Trial 3 includes statement plan reuse for the original journal effect projection. The staged API build ran without database function profiling. The posting wave confirmed 291 MYR and 292 BDT vouchers but took 7,860 ms to dispatch, reached 957 simultaneous requests, and recorded 413 busy responses and four transport failures. The ledger count agreed with the HTTP confirmations. Admin completed 38/40 reads. The mixed wave reached 1,000 in flight and completed 50/50 postings plus 950/950 reads. Its Super Admin fixture failed before timing, and p95 exceeded the budgets in both countries.
- The first trial loaded 171 migrations, and the later trials loaded 172 from the active workspace. Differences in host pressure, the additional workspace migration, profiling and replica count preclude a causal speedup claim. The accounting and Super Admin tests use separate disposable fixtures. The existing localhost profiles are not the target of load.

- Trial 4 isolated the mixed wave and reached 1,000 in flight with Super Admin. Malaysia recorded 25/25 vouchers and 378/475 reads. Bangladesh recorded 24/25 vouchers and 330/475 reads. All 243 rejections occurred in the authorization queue. Super Admin completed 40/40 reads, denied all three out-of-scope probes and left subscriptions unchanged, at 514 ms p95. This is the mixed result with all three services present.
- All 1,708 recorded journals across the four trials were balanced in their respective currencies. All journal counts matched their unique numbers and authorization counts, and none had a mismatched amount or line. The isolated fixture totals are independent and should never be combined as company balances. The first trial includes timeouts with committed journals, so the counts are evidence of why an HTTP timeout alone cannot identify a failed posting.

### Verification

The API TypeScript build, ESLint for the affected API files and formatting checks passed. The 48 focused tests comprise 26 API tests, 14 database tests and 8 rehearsal and migration tests. The disposable PostgreSQL probe verified 500 synthetic identities plus the warmed positive and negative predicates. Deployment and changes to existing databases are outside this rehearsal.

### Reproduction

Use the repository's staged local build and independent synthetic admin test setup described in [queue rehearsal](queue-rehearsal.md). Only run against an isolated local Docker engine. The low-memory option is limited to the desktop harness. It is not a production pool size change.

```sh
node tests/performance/local-money-load.mjs --scale --fresh --pilot --fixture-only --probe-memberships
node tests/performance/local-money-load.mjs --scale --fresh --peak --mixed --with-admin --desktop --profile
node tests/performance/local-money-load.mjs --scale --fresh --peak --mixed --with-admin --desktop --single-api --profile
node tests/performance/local-money-load.mjs --scale --fresh --peak --mixed --with-admin --desktop --single-api
node tests/performance/local-money-load.mjs --scale --fresh --mixed --with-admin --desktop --single-api
```

The JSON report includes queue rejection counts, traffic overlap, read failures, control-plane responses, and per-stage ledger verification. These measurements should not be extrapolated to a hosted service. Before a capacity release, rerun the [dedicated rehearsal](dedicated-rehearsal.md) on an isolated machine. Review the cost of repeated membership resolution with the same authorization and revocation requirements. Do not bypass authorization, relax queue deadlines or automatically retry writes to obtain a pass.
