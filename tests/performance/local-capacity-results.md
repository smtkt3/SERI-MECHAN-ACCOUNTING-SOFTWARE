# Local capacity rehearsal on 29 December 2026

[See the later queue and concurrency rehearsal](queue-rehearsal.md) for the follow-up to these baseline results.

**Release decision — hold.** The workstation has not demonstrated reliable operation for 1,000 simultaneous users across the two editions and Super Admin. The [dedicated Linux procedure](dedicated-rehearsal.md) is prepared and has not run on dedicated infrastructure.

The figures below come from isolated demo databases and actual HTTP submissions to the NestJS API. Each accounting run started from 170 source migrations, two fresh accounting databases, 500 agencies and 10,000 profiles. The load generators used 500 signed identities per edition. Each large wave sent 1,000 primary requests. The Super Admin test adds one owner working across four views. The timing includes initial reads. All values are aggregate and contain no business records. See the [machine-readable evidence](local-capacity-evidence.json).

## Final run with the default PostgreSQL planner

| Edition    | Stage      | Confirmed / attempted | Ledger | Busy 429 | No reply | Reads passed | Post p95 | Read p95 | Other agency |
| ---------- | ---------- | --------------------: | -----: | -------: | -------: | -----------: | -------: | -------: | -----------: |
| Malaysia   | Warm-up    |               25 / 25 |     25 |        0 |        0 |      25 / 25 |  4632 ms |   149 ms |          403 |
| Bangladesh | Warm-up    |               25 / 25 |     25 |        0 |        0 |      25 / 25 |  4684 ms |   138 ms |          403 |
| Malaysia   | Post burst |             148 / 500 |    148 |      352 |        0 |    500 / 500 | 20406 ms |  1756 ms |          403 |
| Bangladesh | Post burst |             175 / 500 |    175 |      325 |        0 |    500 / 500 | 22371 ms |  1701 ms |          403 |
| Malaysia   | Mixed      |               17 / 25 |     17 |        8 |        0 |    258 / 475 | 10803 ms | 10808 ms |          403 |
| Bangladesh | Mixed      |               15 / 25 |     15 |       10 |        0 |    258 / 475 | 11266 ms | 11509 ms |          403 |

The posting burst was split evenly between paying and receiving money. Permission reads followed the burst. Mixed traffic comprised 50 posts and 950 permission reads in the same wave. A 403 is the required cross-company refusal. A 429 or network failure leaves that isolation probe unverified. Busy counts refer to voucher submissions only.

| Stage      | Requests received | Peak in flight | Dispatch window | Admin reads | Admin p95 | Denials |
| ---------- | ----------------: | -------------: | --------------: | ----------: | --------: | ------: |
| Post burst |              1000 |            997 |          284 ms |     40 / 40 |    611 ms |   3 / 3 |
| Mixed      |              1000 |            708 |          517 ms |     40 / 40 |   1378 ms |   3 / 3 |

The posting burst peaked at 997 in-flight requests. All 80 timed Super Admin reads completed across the two bursts, and all six negative checks were denied. The post-burst fixture closed before it recorded the final subscription comparison. That check is unverified in this run. The mixed fixture recorded unchanged subscriptions. After moving the integrity check ahead of optional profiling, a separate local admin run completed 40/40 reads with 258 ms p95, all three denials and unchanged subscriptions. This standalone result cannot establish performance under load.

## Financial integrity

The database check reconstructs expected movements from operation keys and independently checks company, actor, amounts, cash and bank splits, journal lines and numbering, posting authorizations, audit history and one journal outbox event. Unacknowledged submissions are never replayed. Totals include warm-up. The two currencies are kept separate.

| Currency | Payments | Receipts | Journals / requested | Lines |    Debit |   Credit | Mismatches | Ledger minus confirmations |
| -------- | -------: | -------: | -------------------: | ----: | -------: | -------: | ---------: | -------------------------: |
| MYR      |       86 |      104 |            190 / 550 |   570 | 57797.90 | 57797.90 |          0 |                          0 |
| BDT      |      113 |      102 |            215 / 550 |   645 | 64120.15 | 64120.15 |          0 |                          0 |

## Comparisons and limits

| Local configuration            | Post burst confirmed | Post burst in ledger | Peak in flight | Mixed posts in ledger | Mixed reads passed |
| ------------------------------ | -------------------: | -------------------: | -------------: | --------------------: | -----------------: |
| Default, accounting only       |          359 / 1,000 |                  359 |            849 |               46 / 50 |          586 / 950 |
| Generic query plans with admin |           11 / 1,000 |                   19 |            945 |               26 / 50 |          322 / 950 |
| Default with admin             |          323 / 1,000 |                  323 |            997 |               32 / 50 |          516 / 950 |

Isolated reruns confirmed zero mismatches among posted journals. The query-plan experiment recorded eight more journals than confirmations in the post burst. Always reconcile by the original operation ID before considering resubmission. Background load varied across runs, so these comparisons cannot isolate a single cause. The generic planner setting is excluded from the dedicated default.

API admission now bounds membership resolution and subsequent workspace checks together. No cached grants are used. The test issuer, high loopback rate allowance and isolated subscriber fixtures differ from a hosted deployment. This workload does not measure a browser sign-in storm, worker throughput or a single shared production database. The machine was shared with other services and Docker reported 12 CPUs and about 5.7 GiB RAM. This rehearsal did not replace the desktop applications. A separate build and service change ran on the workstation during testing. The final checks on ports 4866, 4867 and 4868 returned HTTP 200.

Require 1,000 actual overlapping requests, successful posting and reads, p95 within 1,000 ms for posting and 300 ms for reads, all expected refusals and complete ledger reconciliation before accepting the dedicated result. Next isolate time in membership and policy queries from posting time and queue wait, then measure the intended subscriber topology with a separate sign-in and worker soak. The proposed database permission consolidation was rejected during automatic review and was not applied.
