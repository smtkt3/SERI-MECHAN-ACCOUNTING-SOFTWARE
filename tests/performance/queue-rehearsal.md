# Local capacity follow-up · 29 December 2026

**Release decision — hold.** The application still refuses some vouchers during a 1,000-write burst. The [previous run](local-capacity-results.md) confirmed 323 and refused 677. All results here are from synthetic HTTP requests to disposable NestJS and PostgreSQL instances. The three installed apps kept their ports and builds. There was no connection to their books or to the live subscriber database.

## What changed

- The API keeps idle sessions for up to three minutes so that short pauses between bursts do not discard every prepared database session. Pool size, statement and queue deadlines remain bounded.
- The workspace guard uses a separate parameterised PostgreSQL read before binding the request. Membership, policy, branch and assurance checks still run. A bound request stays on the existing Prisma path. Native and Prisma transactions now use the same single round trip for transaction-local scope binding. All posting still goes through the original engine.
- The load generator routes pairs of companies to each replica to mix payment and receipt work. The whole company retains replica affinity. Queue counters are sampled after each wave. Rejected, missing and confirmed operations are reported separately. No financial submission is retried.
- The original speed targets remain 1,000 ms for posting and 300 ms for reads, including Super Admin. HTTP p95 includes unsuccessful responses. A peak of 1,000 means all primary requests overlapped at the accounting APIs. Admin traffic is measured separately.

## Decision

The last run confirmed 477 of 1,000 vouchers. Malaysia confirmed 239 and Bangladesh confirmed 238. The API refused 269 requests during access checks and 254 at voucher admission. All 1,000 follow-up permission reads passed. The 50-write, 950-read mix succeeded once on the desktop profile, then dropped to 48 posts and 426 reads in the synchronized repeat. Its 524 read failures and two refused posts coincided with 526 lookup refusals. The two admin batches completed 80 of 80 reads, both above the latency budget. They overlapped the bursts, but missed the exact peak. Do not release for this volume.

## Runs

Each wave uses 500 signed MY and 500 signed BD identities across 500 synthetic companies. The write burst attempts 500 Pay Money and 500 Receive Money vouchers and then performs 1,000 permission reads. The separate mixed wave sends 50 vouchers and 950 permission reads. Admin uses one synthetic operator across four parallel dashboard views over ten rounds per wave. These are API sessions. Browser sign-in, the live subscription database, worker throughput and one shared production database are outside the test.

| Run                     | Posted / 1,000 | HTTP 429 | Mixed posts / 50 | Mixed reads / 950 | Peak in flight |  Admin reads / 40 | Admin p95 ms |
| ----------------------- | -------------: | -------: | ---------------: | ----------------: | -------------: | ----------------: | -----------: |
| Warm pool               |            430 |      570 |               41 |               475 |      992 / 877 | 40 / setup failed |          386 |
| Seven connections       |            428 |      572 |               32 |               462 |      930 / 925 |           38 / 40 |   1180 / 872 |
| Desktop                 |            503 |      497 |               50 |               950 |    1000 / 1000 |           40 / 40 |   1857 / 341 |
| Late diagnostic         |            439 |      561 |               50 |               950 |      974 / 998 |           40 / 40 |   2271 / 444 |
| Synchronized diagnostic |            477 |      523 |               48 |               426 |     1000 / 970 |           40 / 40 |    493 / 422 |

Paired values show the all-posting wave first and the mixed wave second. The first rerun used the longer idle lifetime and replica balancing. Its second admin fixture failed during setup. The seven-connection run added the native guard projection and planner adjustments. Two admin requests returned HTTP 500. The desktop runs retained the native read and used four connections per replica, CPU pinning and connection preparation. The late diagnostic missed its first scheduled start and is excluded from simultaneous-load conclusions. The final diagnostic waits for all 50 k6 workers before setting a common time. Diagnostic timing adds overhead. Background activity varies on this shared PC.

## Desktop timings

| Run                     | Edition | Posted / 500 | Lookup refusals | Voucher refusals | Post p95 ms | Follow-up read p95 ms | Mixed post p95 ms | Mixed read p95 ms |
| ----------------------- | ------- | -----------: | --------------: | ---------------: | ----------: | --------------------: | ----------------: | ----------------: |
| Desktop                 | MY      |          251 |              88 |              161 |       20534 |                   463 |              5688 |              5687 |
| Desktop                 | BD      |          252 |               5 |              243 |       19623 |                   877 |              4422 |              4529 |
| Late diagnostic         | MY      |          215 |               4 |              285 |       18320 |                  6030 |              5382 |              4832 |
| Late diagnostic         | BD      |          224 |               0 |              276 |       20101 |                  4118 |              5164 |              4824 |
| Synchronized diagnostic | MY      |          239 |             131 |              130 |       20322 |                  3176 |              9789 |              9685 |
| Synchronized diagnostic | BD      |          238 |             138 |              124 |       18402 |                   967 |             12041 |              9690 |

Lookup refusals include follow-up permission requests. The late diagnostic had four such failures in Malaysia. Each stage also included one expected denial per edition against another tenant. In the first desktop run the accounting APIs reached 1,000 simultaneous requests in both waves. Super Admin overlapped the write burst but its last read finished before the instant of maximum accounting concurrency. In the mixed wave Super Admin overlapped the peak.

## Where the time went

The synchronized diagnostic reported these arithmetic mean times in milliseconds across admitted work during the posting wave. Lookup includes follow-up reads and the isolation probe. The queue clock starts before admission. Service time starts when work enters its lane. These are different populations, so the columns cannot be added to infer HTTP latency.

| Edition | Lookup service | Lookup wait | Voucher service | Voucher wait |
| ------- | -------------: | ----------: | --------------: | -----------: |
| MY      |             66 |        2222 |             315 |         7544 |
| BD      |             59 |        1773 |             300 |         7234 |

In this repeat, admitted vouchers waited over seven seconds on average before taking about 300 ms to process. PostgreSQL recorded the largest cumulative function self time in membership resolution across the entire diagnostic. Use these observations to prioritize query-plan analysis and capacity testing on the target hardware. Do not skip permission checks or retry uncertain submissions.

## Ledger

The totals include warm-up, posting and mixed waves. Every confirmed operation matched a unique journal with three lines, equal debits and credits, and a posting authorization. Refused submissions left no journal. No unrelated ticket changes were found. All cross-company probes returned 403. The disposable accounting databases and their labelled API replicas were removed.

| Run                     | Currency | Journals | Lines | Pay | Receive |      Debit |     Credit |
| ----------------------- | -------- | -------: | ----: | --: | ------: | ---------: | ---------: |
| Desktop                 | MYR      |      301 |   903 | 151 |     150 | 73443.0100 | 73443.0100 |
| Desktop                 | BDT      |      302 |   906 | 151 |     151 | 70346.0200 | 70346.0200 |
| Late diagnostic         | MYR      |      265 |   795 | 134 |     131 | 64119.6500 | 64119.6500 |
| Late diagnostic         | BDT      |      274 |   822 | 136 |     138 | 67812.7400 | 67812.7400 |
| Synchronized diagnostic | MYR      |      287 |   861 | 145 |     142 | 63694.8700 | 63694.8700 |
| Synchronized diagnostic | BDT      |      288 |   864 | 148 |     140 | 72016.8800 | 72016.8800 |

[Aggregate results](queue-rehearsal.json) include stage totals, timings, control-plane outcomes and queue measurements. [Reproduction instructions](dedicated-rehearsal.md#windows-desktop-follow-up) describe the desktop and dedicated profiles. Use a dedicated runner to measure CPU, queue wait and query plans under stable conditions before sizing a deployment. Keep authorization checks and operation keys intact.
