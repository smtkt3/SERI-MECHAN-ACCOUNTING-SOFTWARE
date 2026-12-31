# Concurrent split vouchers on the two local demos

## Scope

The posting test uses the PostgreSQL gateway called by the direct voucher repository. It tests the accounting engine, company locks, role checks, idempotency, approval records and ledgers. It supplies synthetic verified staff context as an integration fixture. Authentication, HTTP, API connection pools and browser rendering are outside this timing measurement. Only general payment and receive vouchers run through the write test.

Run `node tests/performance/local-money-load.mjs` from the repository root with the two local synthetic profiles running. The script verifies Docker Desktop's local pipe, the PostgreSQL 17.12 image, company IDs, currencies and split policies before reading. It streams a snapshot of each demo into a separate PostgreSQL instance on private temporary storage without publishing a port. It generates 12 staff identities per copy. Each identity uses the same approved demo role via a distinct membership. The PostgreSQL runtime role posts vouchers. No company setup or ledger writes run against the installed apps.

The two editions run together. Durations include the client's transaction, including PostgreSQL waits, measured using pgbench logs. The script exits unsuccessfully for a lock timeout even when all committed entries reconcile. An intentional duplicate sends the same operation six times concurrently per voucher type. The other stages use independent operations without retries.

| Stage | Per edition     | Purpose                                                              |
| ----- | --------------- | -------------------------------------------------------------------- |
| 0     | 1 client × 4    | Initial connection and baseline                                      |
| 1     | 4 clients × 4   | Moderate concurrent payments and receipts                            |
| 2     | 12 clients × 10 | Unrestricted burst                                                   |
| 3     | 12 clients × 1  | Two distinct vouchers, six submissions each                          |
| 4     | 12 clients × 10 | Same amounts as stage 2 with new IDs and two test-only posting slots |

Stage 4 simulates queuing in the harness using two transaction-scoped locks before entering the gateway. The existing accounting locks and four-second gateway lock timeout remain in place. The harness includes wait time in latency. This experiment does not add a queue to the application.

For each operation the verification query reconstructs the expected cash, bank and counter-account movements using exact PostgreSQL numerics. It checks actor, tenant, company, currency, date, document type, posted workflow, approval, audit history, outbox, journal number, debits and credits. It matches missing operation IDs to the timeout log, checks the database-wide changes in counts, and verifies the source counts after removing the temporary databases.

## Browser check

Run `node tests/browser/concurrent-money.mjs --volume` in the local test profile with the installed demo credentials injected into the process. It uses independent Chromium sessions on the existing Malaysia and Bangladesh addresses. It checks concurrent sign-in, separate identities, voucher screens, split inputs, registers, layouts and sign-out. It never clicks Save & Post in the installed books.

For the paced comparison, add `--paced` after `--volume`. The same eight users sign in together. The administrators check receipts before payments while six staff members start refreshing two seconds apart. This changes only the browser test schedule. Supply `BD_PREVIEW_PASSWORD`, `BD_REVIEWER_PASSWORD`, `BD_TREASURY_PASSWORD`, `BD_VOUCHER_PASSWORD` and `BD_VOUCHER_SECOND_PASSWORD` through the existing local test profile. Do not store credentials in the repository.
