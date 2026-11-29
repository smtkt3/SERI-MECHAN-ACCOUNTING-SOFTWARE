# Phase 05A local release review

**29 November 2026, Asia/Kuala_Lumpur**

Reviewed the Phase 05 candidate from the clean starting HEAD `2a866f75c7aac5bd7c55a875a0a4fce173549378` and reconciled its reported 182 passing tests. Migrations 01–09 match `d273c62bf337240ec057cdf523c6e82e78b6a4bf` byte-for-byte. Migrations 10–11 match their published SHA-256s. The checkpoint records the Phase 05 candidate and only this review's local changes.

## Confirmed findings and resolutions

| Severity                  | Finding                                                                                                                                                                                                                                 | Resolution and evidence                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| High financial integrity  | The Phase 05 receipt authorised the canonical intent, then the gateway independently resolved the current mapping, policy and FX. The original lock-wait test showed a command approved against one mapping posting to another account. | Migration 12 binds new posts to the independently approved resolved effect. The amount, account and mapping, dimensional and FX provenance, policy and period, and original reversal linkage are included. Mapping, policy and FX changes reject the stale receipt with `POSTING_APPROVAL_EFFECT_MISMATCH` (409). Affected callers can obtain fresh approval after lock-confirmed absence. |
| Medium evidence integrity | The deferred constraint required an audit and outbox row with matching journal scope and ID. It accepted the rows based on existence alone, regardless of their event metadata and payload.                                             | Migration 12 verifies the exact journal-derived audit fields, event types, payload, canonical SHA-256 and shared correlation. Local fault triggers supplied incorrect audit correlation and an incorrect outbox journal ID with a valid recomputed hash. Both returned `JOURNAL_EVIDENCE_MISMATCH` (422), left no committed journal, and allowed the correct attempt after fault removal.  |

The adapter evaluates the same deferred PostgreSQL constraint before returning from the posting transaction callback. PostgreSQL still enforces it at commit for other callers. The hashed projection excludes generated identifiers, number allocation and transport correlation. Scope, request hash, original approver evidence, separate preparer identity and expiry are checked against the immutable receipt. An older unbound receipt remains historical evidence and cannot authorise another journal. No approval issuance path was added.

## Reviewed controls

- **Post and reversal trace.** The internal NestJS service derives actor, legal company and scope from the verified backend context and requires AAL2. A reversal also requires reversal permission and the approved original journal identity. The adapter uses the existing scoped Prisma transaction, calls the parameterised gateway and independently verifies exact effects using the existing 80-digit decimal context. PostgreSQL uses the trusted scope and actor context to recheck active membership and current permissions before and after acquiring the company gates. Transaction-local settings are context propagation and do not authenticate users.
- **Privileges and receipts.** Gateway functions use restricted `erp_migrator` ownership, fixed `pg_catalog` search paths and schema-qualified references. The posting and reconciliation gateways provide the runtime entry points. Runtime has zero direct approval-receipt access and no issuance privilege. Scope, actor separation and canonical request binding cover source occurrence, dates, line intent, dimensions and reversal identity. Unused expired receipts fail. Journal uniqueness consumes the receipt once. A committed replay checks current access and the original key, fingerprint, receipt and actor, and has no numbering or current configuration side effects. Local tests suspended the maker's company membership after commit and proved both paths denied access even with a previously valid application context.
- **Commit-time checks.** Headers require two or more contiguous balanced lines and exactly one linked audit and outbox event. The deferred check, immutable row and truncate triggers, scoped foreign keys and no runtime write grants prevent incomplete entries, direct runtime changes and post-finalisation appends. A unique scoped reversal link prevents a second full reversal. Existing tests confirm original lines, accounts, amounts, FX references and dimensions are retained when debit and credit sides invert.
- **Recovery.** A simulated lost commit response returned the original receipt by authorised reconciliation and left one journal. A lost response on rollback returned `PostingOutcomeUnknownError` and issued no second write. A new attempt is safe after the authorised read takes the same company lock against the authoritative writer and proves absence of the matching journal and any source-event collision. An unavailable read or conflict leaves the original outcome unresolved.
- **Regression meaning.** The older IAM test still checks its 14 platform and two legacy audit tables. The Phase 04 checks assert exact table and privilege inventories. The dirty-migration test explicitly pins the eight predecessors and Migration 09. Phase 05 checks the six new tables and gateway privileges separately. No assertion was skipped or weakened.

An inactive or non-postable historical account returns `REVERSAL_ACCOUNT_REMEDIATION_REQUIRED`. An independently authorised account-maintenance operation may restore eligibility where company policy and existing controls permit it. The reversal remains blocked if that is unavailable. A future outbox relay can claim and retry via a separate mutable delivery ledger keyed by event and destination while the envelope and payload stay immutable. Actual receipt issuance and relay dispatch are deferred. [Reversal policy](../accounting/phase-05-reversal-policy.md) · [Outbox contract](./phase-05-accounting-engine-architecture.md#transactional-outbox)

## Populated upgrade and interrupted migration

A disposable PostgreSQL 17 database reached nine finished migrations under `erp_migrator` before adding synthetic organisation, security, financial profile, fiscal calendar, COA, control and posting mapping, FX and audit fixtures. The rehearsal captured all 31 business table digests and 1,070 catalog entries. The input manifest digest for the isolated review run was `d5c3db2afcf1409171639ee394400c085b17af48f3c2998100d6d25a974dd950`.

Migration 10 committed and all six new tables had forced RLS and zero runtime, anonymous or authenticated table privileges. The posting function was absent. The rehearsal induced a fault at Migration 11's final permission update in the disposable database without altering either migration file. The fault marker proved that the statement was reached. Prisma returned a failure and recorded an unfinished Migration 11 with the reviewed checksum. The gateway was absent and the catalog and data exactly matched the Migration 10 snapshot.

After removing the fault and proving rollback, the rehearsal ran `prisma migrate resolve --rolled-back` for the failed attempt. The unchanged Migration 11 and forward-only Migration 12 then completed. Twelve finished checksums, the failed historical attempt, Prisma's zero diff, 37 application tables and 1,362 catalog entries reconciled. Existing business rows and control definitions were preserved. The only planned business-row changes were four permission descriptions. [Hosted deployment package](../database/phase-05-hosted-migration-plan.md)

## Bounded local posting benchmark

Disposable PostgreSQL 17.12 on Docker Desktop Linux (12 virtual CPUs, 5.67 GiB configured RAM), local Windows x64 Node 24.18.0, ten application pool connections, 100 server connections. Two warm-up posts per company and line shape preceded measurement. Each case submitted 24 distinct same-currency commands through the actual NestJS service, with preparation and synthetic approval issuance outside the timed interval. The distributed cases split work evenly across two companies. Per-request latency spans service entry through commit. Throughput uses the case's elapsed wall time. Lock observations sample PostgreSQL at a nominal ten-millisecond interval and cannot measure exact wait durations.

| Lines | Callers | Companies | Committed | Journals/s | p50 ms | p95 ms | Peak advisory waiters | Lock samples with wait |
| ----: | ------: | --------- | --------: | ---------: | -----: | -----: | --------------------: | ---------------------: |
|     2 |       1 | One       |     24/24 |      50.13 |  20.05 |  25.39 |                     0 |                   0/33 |
|     2 |       1 | Two       |     24/24 |      50.31 |  19.86 |  22.88 |                     0 |                   0/34 |
|     2 |       4 | One       |     24/24 |      61.79 |  56.29 | 102.81 |                     3 |                  27/30 |
|     2 |       4 | Two       |     24/24 |     150.80 |  24.89 |  39.04 |                     2 |                   5/14 |
|     2 |       8 | One       |     24/24 |      40.62 | 156.55 | 308.48 |                     7 |                  37/40 |
|     2 |       8 | Two       |     24/24 |     123.14 |  53.11 |  81.69 |                     6 |                  13/15 |
|    32 |       1 | One       |     24/24 |      24.13 |  41.26 |  44.24 |                     0 |                   0/62 |
|    32 |       1 | Two       |     24/24 |      24.23 |  39.73 |  45.39 |                     0 |                   0/63 |
|    32 |       4 | One       |     24/24 |      28.40 | 139.02 | 148.31 |                     3 |                  50/53 |
|    32 |       4 | Two       |     24/24 |      59.25 |  60.89 |  78.61 |                     2 |                  15/26 |
|    32 |       8 | One       |     24/24 |      29.82 | 254.73 | 262.80 |                     7 |                  46/50 |
|    32 |       8 | Two       |     24/24 |      51.81 | 132.89 | 176.36 |                     6 |                  27/31 |

All 288 measured journals balanced, used complete line sets and had unique company journal numbers. The run recorded zero failed submissions, timeouts or retries. The exclusive company COA gate raised tail latency at higher caller counts. Planning capacity requires expected journal sizes and currency mixes, bursts and company concentration, concurrent configuration changes, database sizing, expected network latency and service-level objectives. The protocol was preserved and the figures describe only this workload.

## Verification and artifact evidence

| Gate                                                                                                                           | Result                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`, `pnpm prisma:validate`, `pnpm build`                                                         | Passed. Turborepo completed all nine build tasks.                                                                                   |
| `pnpm typecheck:root`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`                                                      | Passed. The local ESLint process used a 4 GiB Node heap.                                                                            |
| `pnpm test`                                                                                                                    | 84 unit and 9 architecture tests passed.                                                                                            |
| `pnpm test:integration --maxWorkers=2 --disableConsoleIntercept`                                                               | 94 tests passed across nine files on disposable PostgreSQL, for 187 total with zero failures and zero skips.                        |
| `pnpm test:integration --maxWorkers=1 --disableConsoleIntercept tests/integration/phase05-journal-posting.integration.test.ts` | Isolated reproduction of the populated upgrade and benchmark. The final focused rerun passed all 29 posting cases.                  |
| `pnpm audit --prod`, `pnpm audit --audit-level=high`                                                                           | Both exited successfully. No production advisories were reported. The full audit reported two moderate development-only advisories. |
| `git diff --cached --check` and staged secret scan                                                                             | Passed. The staged paths match the reviewed scope.                                                                                  |

The production build from `infrastructure/docker/api.Dockerfile` produced `travel-erp-phase05a-api:local` (`sha256:957f7234444499d6323e82c2eb31788c536e5d6f4baab785e82c0658d543379c`). Its embedded migration SHA-256s matched the manifest, the accounting engine was present, the runtime user was non-root, and development tools were absent. An isolated PostgreSQL 17 replay under the restricted migrator backed both API health routes, which returned HTTP 200. The existing production worker image `travel-erp-phase05-worker:local` (`sha256:a91c03346b9baa40123b93299911e43302386e864542c709298e85fe4c51046c`) repeated its offline smoke successfully. Worker production inputs were unchanged.

The benchmark table records the isolated run. The full integration gate also ran all 12 cases under its own test-run load.

## Migration manifest and checkpoint

| Order | Directory                                                   | SHA-256                                                            |
| ----- | ----------------------------------------------------------- | ------------------------------------------------------------------ |
| 10    | `20261129050000_phase05_journal_and_posting_evidence`       | `883cf6a94f2798672adb380653420bcfaa31b95df32c66d882ab7db4548259b9` |
| 11    | `20261129050100_phase05_posting_integrity_and_gateway`      | `c387b2e8ece436e682d2682a98db033efd25e55b893e9a593a88457ab5876d5e` |
| 12    | `20261129050200_phase05a_bind_approved_effect_and_evidence` | `ce445ac328c4e91e3b93053f24c72f4beeb7d1f312a50dcbf34bb819f6ab5dd6` |

The full local checkpoint SHA is the commit containing this report. Inspect it with `git log -1 --format=%H -- docs/architecture/phase-05a-release-review.md`. The delivery summary also records it.

## Readiness verdicts

| Area                                      | Verdict                                                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local financial correctness               | The reviewed posting, rollback, replay and reversal cases pass.                                                                                        |
| Authorisation and database security       | The tested role, scope, approval, MFA and integrity boundaries pass.                                                                                   |
| Upgrade and interrupted-deployment safety | The populated rehearsal and controlled Migration 11 rollback pass.                                                                                     |
| Measured local concurrency                | The benchmark passes integrity checks. In-company contention is measurable at eight callers.                                                           |
| Hosted development deployment             | The package is ready for separately authorised execution after live preflight and successful restoration of a fresh encrypted hosted Phase 04A backup. |
| Actual company posting                    | Blocked until genuine approvals and a reviewed issuance workflow exist. All ACC-01–ACC-11 decisions remain open.                                       |
