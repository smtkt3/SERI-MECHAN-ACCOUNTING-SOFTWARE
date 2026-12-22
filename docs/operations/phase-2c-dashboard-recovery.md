# Phase 2C — staff dashboard, sustained reads and recovery

21 December 2026 · Bangladesh first, then Malaysia · implementation `639c257`

## Change

The dashboard and receipt list repeatedly resolve each staff member's permitted branches and check record ownership. Migration `20261221122000_branch_lookup_plans` lets PostgreSQL reuse the query plans for those two lookups. The functions resolve permissions on each request. The migration preserves execution roles, grants, volatility, search paths and row security. It changes no journal entries and stores no permission results.

## Local API measurements

Each disposable company had 20 sales posted through the API, ten in each branch. The same four requests ran concurrently after three warm-up rounds. The baseline used the prior 113 migrations and measured 20 rounds. The sustained test used 114 migrations and ran for at least three minutes with at most four concurrent requests and two rounds per second. Timings include local HTTP, response processing and assertions. Percentiles use nearest ranks.

Every measured request verified one of the following results.

- Staff dashboard with ten sales, 1,000.0000 in sales, 1,000.0000 in receivables and 700.0000 in payables.
- Owner dashboard with 20 sales, 3,200.0000 in sales, 3,200.0000 in receivables and 2,300.0000 in payables.
- Exactly the ten expected staff receipt IDs.
- Staff trial balance with 1,700.0000 on each side in the selected country's currency.

After the read load, reassigning the employee to the other branch changed the existing session's dashboard to 2,200.0000 in sales and receivables and 1,600.0000 in payables. The owner retained both branches. Accounting counters and versions remained unchanged.

Times below are **median / 95th percentile** in milliseconds.

| Profile             | Rounds | Reads | Seconds | Staff dashboard | Owner dashboard | Staff register | Staff trial balance |
| ------------------- | -----: | ----: | ------: | --------------: | --------------: | -------------: | ------------------: |
| BD baseline         |     20 |    80 |  47.067 |     781 / 1,625 |       171 / 491 |  2,218 / 4,211 |           183 / 431 |
| BD sustained        |    200 |   800 | 180.177 |     647 / 1,315 |       143 / 368 |    204 / 2,508 |           143 / 362 |
| MY baseline         |     20 |    80 |  41.894 |   1,366 / 2,236 |       251 / 997 |    402 / 4,207 |           261 / 714 |
| MY sustained        |    148 |   592 | 180.284 |     810 / 2,708 |       205 / 886 |    262 / 2,458 |           202 / 837 |
| MY sustained repeat |    224 |   896 | 180.196 |       548 / 983 |       122 / 239 |    147 / 2,380 |           126 / 251 |

All 2,288 measured requests across the three sustained runs passed their response and accounting checks. The short baselines add another 160 reads. The BD baseline was collected before adding the migration. The MY baseline used the same historical migration boundary in the test launcher.

In BD the median staff dashboard response fell by 134 ms and the 95th percentile fell by 310 ms. In the first MY run the median fell by 556 ms, but the 95th percentile rose by 472 ms. A repeat without simultaneous browser work recorded a median of 548 ms and a 95th percentile of 983 ms. The slowest staff dashboard request still took 7,823 ms. The shorter baseline and varying host load make the precise speedup uncertain. Investigate slow requests on the deployment host before making a capacity commitment.

## Independent branch checks

The [Phase 2B two-sale test](phase-2b-access-recovery-performance.md#performance-under-simultaneous-reads) also passed again with 80 measured reads per country. Staff dashboard medians and 95th percentiles moved from 334 / 548 to 257 / 308 ms in BD and from 350 / 864 to 280 / 694 ms in MY. The test reassigned staff, restored a separate PostgreSQL copy and verified branch scope, revoked branch access on the source fixture and rechecked the owner's consolidated view.

## Independent recovery from Google Drive

Each country used a separate disposable PostgreSQL source, synthetic transactions, a private test object store and a separate random encryption key. The private store was frozen for the database snapshot. Only the encrypted archives were uploaded to the owner-only Google Drive folder. The original processes had exited before the independent restores. Both fresh browser downloads matched their original SHA-256 checksums. A new process for each country used just that country's downloaded archive, key and the tested application build to start an empty PostgreSQL target and private test store. No installed backup, existing customer data or real provider credentials were used.

| Download                     | Archive bytes | ERP schemas | Tables | Catalog entries | Applied migrations | Private files |     Debits |    Credits | Restore and verify |
| ---------------------------- | ------------: | ----------: | -----: | --------------: | -----------------: | ------------: | ---------: | ---------: | -----------------: |
| BD · BDT · Asia/Dhaka        |     4,370,871 |          12 |    123 |           4,901 |                114 |            21 | 4,510.0000 | 4,510.0000 |           20.583 s |
| MY · MYR · Asia/Kuala_Lumpur |     4,370,607 |          12 |    123 |           4,901 |                114 |            21 | 4,510.0000 | 4,510.0000 |           19.627 s |

Both recoveries matched the source table digests, database definitions, migration names and checksums, access grants, receipt allocation of 50.0000, supplier allocation of 60.0000, committed operation and private object inventory. The verifier also decrypted the synthetic customer profile. All 14 recovery and failure checks ran in each case. They covered a wrong key, tampered ciphertext, changed or missing data, altered database controls, unauthorised reads and private storage interruption followed by authenticated recovery. The restore times exclude upload, download and key retrieval.

The first BD capture stopped on an obsolete fixed migration count. The updated verifier compares the full ordered migration list and its checksums with the repository. The corrected capture and its independent restore passed.

## Follow-up on 22 December 2026

Both downloaded dummy archives passed a second restore with a separate offline file. See [country recovery](country-recovery.md) for the new daily local database job, offline key handling and current restore procedures. The results and limitations below describe the original 21 December exercise.

## Limits and next steps

- The load test exercised concurrent reads against two populated branches on a shared development PC. It did not exercise production volumes, concurrent writes, a remote network or a full working day. Retest on the chosen host with representative data before setting a response-time target.
- Recovery covered the ERP database and its private test files. Hosted identity, email, DNS, client-only exports, real object storage and rebuilding a lost host need separate testing.
- The independent test keys remain protected by the local Windows user account outside the checkout and Drive. Loss of that account or computer could prevent decryption. Before relying on production backups, arrange a separately protected recovery key accessible from a replacement machine, rehearse that restore and agree on acceptable data loss and downtime.
- These were manual one-time test uploads. No recurring backup, deployment or migration on installed systems was performed.
- Before and after the exercise, read-only checks matched the company and applied migration counts, journal header and line counts and journal content fingerprints in all four installed MY and BD development and staging databases. These checks cover those records only.

## Repeat safely

Build the API, worker and packages first. Use local Docker in a clean environment without installed database, integration or provider overrides. Run BDT before MYR and use a fresh process for each test.

1. Set `ERP_TEST_CURRENCY_REHEARSAL` to the selected currency and `ERP_LOCAL_AUTHENTICATOR=1`. Run the first command below once with `ERP_TEST_BRANCH_LOAD=baseline`, then with `ERP_TEST_BRANCH_LOAD=sustained`. Require one passing case and the `COUNTRY_LOAD` result each time.
2. Clear `ERP_TEST_BRANCH_LOAD`, set `ERP_TEST_BRANCH_RECOVERY=1` and rerun the first command with the filter `isolates two populated branches`. Check the branch timings and the separate PostgreSQL recovery result.
3. In a fresh process set `ERP_TEST_CURRENCY_REHEARSAL` and `ERP_RECOVERY_EXPECTED_CURRENCY` to the same currency. Run the [private recovery procedure](../database/backup-and-recovery.md#7-coupled-private-evidence-and-erp-restore) with a new independent test key and empty directory for each country. Wait for the source to shut down. Only the encrypted archive belongs in approved private backup storage. Keep the key, local reports and application credentials separate.
4. Retrieve the archive into an empty folder and verify the original checksum. Use that folder for `ERP_RECOVERY_EVIDENCE_DIR`. In a fresh process set the expected currency, independent key path and `ERP_RECOVERY_REPLAY_ARCHIVE` filename and run the second command. Require the archive replay and offline key validation to pass, plus `PRIVATE_RECOVERY` and a new verification report. Using the original directory only tests local replay.

```powershell
corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/phase08-ticketing.integration.test.ts --maxWorkers=1 -t 'sustains scoped staff'
corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/private-archive-restore.integration.test.ts --maxWorkers=1
```
