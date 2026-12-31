# Malaysia and Bangladesh voucher load rehearsal

Local synthetic installations, 29 December 2026. Release result **failed under simultaneous load**.

## Ledger verification

The measured run used separate disposable PostgreSQL 17.12 databases. Twelve synthetic staff members per company submitted general payment and receipt vouchers through the same database function used by the API. Each voucher contained a cash line, a bank line and an expense or income line. These are actual commits in the disposable copies. The ledger test supplies the synthetic identity and assurance context directly and does not measure authentication, HTTP or API response time.

| Test per company                               |      Malaysia |    Bangladesh |
| ---------------------------------------------- | ------------: | ------------: |
| Single user baseline                           |           4/4 |           4/4 |
| 4 users per country                            |         16/16 |         16/16 |
| 12 users per country, immediate dispatch       |        95/120 |        98/120 |
| 12 duplicate submissions for 2 operations      |    2 journals |    2 journals |
| 12 users per country, 2 test slots per company |       120/120 |       120/120 |
| Total distinct committed payments              |           118 |           118 |
| Total distinct committed receipts              |           119 |           122 |
| Total payment value                            | MYR 12,407.23 | BDT 12,403.19 |
| Total receipt value                            | MYR 13,699.13 | BDT 14,040.42 |
| Total debits, equal to total credits           | MYR 26,106.36 | BDT 26,443.61 |
| Net cash movement                              |    +MYR 47.12 |   +BDT 197.48 |
| Net bank movement                              | +MYR 1,244.78 | +BDT 1,439.75 |
| Verified journal lines                         |           711 |           720 |

All 477 posted journals matched the expected accounts, amounts, currency, staff, voucher workflow, approval records, audit actions and outbox events. All 47 missing operation IDs matched the timeout log. No additional postings were found. The two sets of duplicate requests created one payment and one receipt per edition. Snapshot and teardown checks found no differences in the installed journal, line, authorization or ticket counts. The disposable copies were removed.

## Timing and limits

The two countries ran together with 24 transactions in flight at peak. Unrestricted bursts hit the four-second lock timeout when waiting for the company chart of accounts lock. Earlier runs also showed variable performance, including timeouts at four writers per edition on a busy machine. In a preliminary twelve-writer run, Malaysia recorded 35 timeouts and Bangladesh 34. The initial reconciliation script compared a UUID to a text ID. The figures in the table above come from a fresh run after fixing that comparison.

| Measured client transaction time              | Malaysia p95 | Bangladesh p95 |
| --------------------------------------------- | -----------: | -------------: |
| 4 writers                                     |       3.74 s |         3.86 s |
| 12 writers, including failed attempts         |       5.49 s |         5.70 s |
| 12 clients, 2 test slots, including wait time |       8.79 s |         9.09 s |

Two slots cleared the same workload with fresh IDs in 35.3 seconds across both countries. The slowest attempt took 10.64 seconds. Only the harness used these slots. No application change was made. This is a comparison on a shared workstation with other services and builds running. It does not establish a production user limit.

## Browser rehearsal

Eight separate Chromium contexts used three Malaysia and five Bangladesh test profiles on the established loopback addresses. The test exercises sign-in, session isolation, dashboards, calendars and voucher screens without posting into installed books. The two Bangladesh voucher reviewers first open the walkthrough and must switch to company records.

On the synchronized run, all eight users reached the expected workspace in 4.59 to 24.21 seconds. Simultaneous dashboard refreshes during payment entry then produced timeouts in both editions and an ERP service-unavailable response in Bangladesh. A previous cold run had also timed out at workspace startup. Earlier setup attempts using two absent local profiles or while the local Bangladesh build was switching were excluded from the measured runs.

On the paced comparison run, all eight users reached company records in 5.56 to 10.93 seconds. Both administrators completed the payment and receipt checks at five screen widths. A Bangladesh reviewer recorded a 500 response, which failed the run. Bangladesh database logs showed statement timeouts in `business.staff_chat` and `business.exception_summary` at 09:00:56 UTC, at the same time as API failures. The logs do not establish which request belonged to that reviewer.

The final profile checks found HTTP 200 on `https://127.0.0.1:4866/sign-in` and `http://127.0.0.1:4868/sign-in`. The installed Malaysia demo retained 25 journals and 18 ticket documents. The Bangladesh demo retained one journal and zero ticket documents. No temporary load containers remained.

## Recommended release gate

Before releasing, test a bounded per-company admission queue ahead of opening the posting transaction. Keep the existing lock order, posting deadlines and idempotency checks. Reconcile any uncertain outcome by operation ID before another submission. Investigate the two background reads separately, then rerun both the synchronized and paced browser checks on an isolated host with the intended production resources. Verify actual HTTP posting through authenticated staff sessions in disposable staging before claiming end-to-end throughput.

[Load harness and scope](local-money-load.md) · [Measured results](local-money-results.json)
