# Codex Phase 04A final remediation report

**Date** 29 November 2026 (Asia/Kuala_Lumpur)

## 1. Executive summary

The release-blocking account-mapping defect is resolved locally. PostgreSQL and NestJS reject changes that would invalidate active mappings. The chart of accounts and fiscal calendar now take their company advisory locks before row locks. Migration 09 replays cleanly under the restricted migrator, and a disposable restore verified all ERP schemas and the migration history from one snapshot.

The original 122 tests were preserved. The final baseline is **145 passing tests**, with zero failures and zero skips. Hosted development remains at the previously recorded five migrations pending a fresh, separately approved preflight and deployment.

## 2. Preservation checkpoint

`768d85a4c0766c57e7956681fe33eda691d05b4a` was created from `03b7453f2895fe59da167cfaf279e38c687f5a43` with the subject `chore(accounting): preserve Phase 04A implementation and Codex handover baseline`. The staged paths were reviewed, secret and artifact exclusions checked, and the migration checksums reconciled. The commit message records the open mapping defect and preservation scope.

## 3. Account eligibility correction

- Active control mappings require an active posting account, the control flag and the classification assigned to that purpose, where the current purpose model defines one.
- Active ordinary posting mappings require an active posting account. When the mapping start and account expiry are supplied, the start must fall on or before expiry. Ordinary mappings may use accounts without the control flag. Posting-time dates and currency still need validation against the eventual journal command.
- Account updates and deactivation reject incompatible active mappings. The API returns `409 MAPPED_ACCOUNT_ELIGIBILITY_CONFLICT`. An authorised operator can explicitly deactivate or replace an incompatible mapping through the existing MFA-gated mapping endpoints before editing the account. The operation records the old and new mapping targets and versions in the existing audit trail. The service applies changes and audit writes in one transaction.

## 4. Database and application changes

Migration 09 adds early statement triggers for scoped runtime writers on accounts, both mapping tables, financial years and periods. The existing transaction-scoped company keys remain in use. The database requires `READ COMMITTED` on these write paths so validation after a wait sees committed data. Mapping validation locks the target account `FOR SHARE`, protecting it from non-key updates. The account trigger revalidates active mappings on eligibility edits. The additional year trigger preserves adjustment-period alignment.

Phase 04 account/mapping and calendar write paths acquire the advisory lock before loading mutable records or taking explicit row locks. Mapping promotion, replacement and audit effects share one Prisma transaction. The account API keeps classification outside its update contract. The new SQL guard protects classification on direct restricted writes.

## 5. Mapping concurrency results

Real PostgreSQL tests on independent connections verified all of the following:

- The runtime role cannot deactivate an account in use, remove its posting or required control flag, change an incompatible classification, or expire an account before a posting mapping's start.
- Creation, activation and replacement contend on the COA advisory lock. A competing write that would make a new or updated control mapping invalid fails after the other transaction commits. A separate company can write while the contested company remains blocked.
- A raw SQL posting mapping committed ahead of an API edit is seen by that edit, which returns the expected conflict with the account and audit state unchanged.
- Audited deactivation and replacement allow a subsequent account change. Another ordinary posting account may be the replacement without acquiring a control flag. A failed mapping batch rolls back account promotion, mapping rows and audit entries together.

## 6. Financial calendar locking results

The canonical order takes the company calendar advisory lock before financial year or accounting period rows. Year generation locks its parent only after the advisory gate and inserts new rows. Existing single-period lock/reopen paths take the same exclusive gate before locking the period. When both company locks are needed, take calendar before COA.

Bounded real PostgreSQL tests confirmed that a competing year-boundary write can finish while period generation waits for the advisory lock without already holding the year row. Generation then uses committed dates, simultaneous overlapping period writes cannot both commit, and a year extension cannot strand an adjustment period. The previous year-shrink versus period-insert and approval/period-reopen tests remained in the suite. The contract distinguishes preventing the identified lock inversion from detecting other PostgreSQL deadlocks. Retry a known abort in a fresh transaction after revalidation. Reconcile an uncertain commit by authoritative state and idempotency first.

## 7. Migration 09

`packages/database/prisma/migrations/20261129040300_phase04a_mapped_account_and_calendar_integrity/migration.sql`

SHA-256 `59e49b0d3876edba66551e17e63bb31cb29d49acc93937b28de5c51b1b63dc27`.

This is a forward-only, PostgreSQL 17-compatible migration with explicit `BEGIN`/`COMMIT`, bounded lock and statement timeouts, dependency-free catalog checks and no new extension, table, role or persistent privilege. Existing-data checks run under the restricted migrator with transaction-local owner read policies on the locked tables. Forced RLS stays enabled, and the policies are removed before commit. A separate dirty Phase 04A database proved the migration fails atomically on an invalid mapping, leaves the record for review, and installs no triggers or validation policies. Migrations 01–08 retain their original bytes.

## 8. Pending hosted migration checksums

All filenames below are `migration.sql` inside their named directory under `packages/database/prisma/migrations/`.

| Order | Directory                                                       | SHA-256                                                            |
| ----- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| 06    | `20261129040000_phase04_financial_config_calendar_coa`          | `85c593f0467d1d11b80ba72094ea458e328456725c4cbfca7b4ea6622e97aba7` |
| 07    | `20261129040100_phase04_financial_rls_triggers_and_grants`      | `ee591336d26e4c70c139b67c679fde3fe02ea2e7f556527270da25c5de3aa15a` |
| 08    | `20261129040200_phase04a_financial_integrity_hardening`         | `919ff3d40780b5fbc02bf1cdd77e17794304085b79f8daf364f5a4ede9332dd4` |
| 09    | `20261129040300_phase04a_mapped_account_and_calendar_integrity` | `59e49b0d3876edba66551e17e63bb31cb29d49acc93937b28de5c51b1b63dc27` |

## 9. Test environment safety

All seven PostgreSQL-backed integration files create fresh local Testcontainers. The runner rejects `TEST_DATABASE_URL`, Docker address/context overrides and external dotenv overrides before fixture setup. It verifies the generated connection is local. If the Docker engine cannot start a test container, the suite fails at setup. CI uses the same disposable test entry point. Safety tests cover external, local shared and local lookalike database destinations and override variables. Docker Desktop's Windows CLI was added to the verification process's PATH. Hosted connection variables were excluded from the local test process.

## 10. Local backup and restoration

Disposable PostgreSQL 17 imported one exported read-only snapshot into two custom-format dumps. The first contained the 12 ERP schemas, and the second contained only `public._prisma_migrations`. Both inventories were checked and restored with `--exit-on-error` after applying the database bootstrap to an empty disposable destination.

The local rehearsal compared counts and digests for all application tables, plus schema/table/function ownership, constraints, indexes, policies, functions, triggers, effective grants and forced-RLS configuration. It compared all nine restored migration checksums to the source files. The restored runtime role saw only the selected company's records, saw zero rows without scope and was denied access to migration history. Test archives were deleted inside the disposable container. The separate backup and restoration of actual hosted data remain release gates. [Backup and recovery runbook](../database/backup-and-recovery.md)

## 11. Phase 05 integration contract

The contract now defines the lock order for calendar, COA, policy and account reads, then numbering. It addresses the first-use write case, where the required exclusive COA lock must be taken at the start, and requires posting-time validation of scope, permission, policy and historical FX, year/period state, mapping/account eligibility, and dimensions. It includes real PostgreSQL acceptance cases for account edits, mapping/policy replacement, period close/reopen, and safe rollback. The 80-digit financial math and approved storage scales remain authoritative. [Phase 05 contract](../accounting/phase-05-accounting-engine-contract.md)

## 12. Documentation corrections

Updated current rules, ADR references, database standards, development status and backup/deployment instructions for 80-digit working precision, Phase 05 engine scheduling, current database names, `NUMERIC(20,10)` exchange rates, Session Pooler or Direct ports, and canonical locking. Earlier completion reports retain their historical results with supersession notices.

The 73-page Master Blueprint V2 was supplied separately and remains outside the checkout. Its workflow pages 5–44, posting examples 01–64 on pages 45–52 and report catalogue 001–100 on pages 53–57 correspond to the itemised requirements register. Repository governance and the approved roadmap continue to set the implementation phases.

## 13. Complete regression results

| Command                          | Exit code | Result                                                                |
| -------------------------------- | --------: | --------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` |         0 | Lockfile accepted                                                     |
| `pnpm prisma:validate`           |         0 | Prisma schema valid                                                   |
| `pnpm typecheck`                 |         0 | Uncached workspace typecheck                                          |
| `pnpm typecheck:root`            |         0 | Strict root and test typecheck                                        |
| `pnpm lint`                      |         0 | Passed                                                                |
| `pnpm format:check`              |         0 | Passed                                                                |
| `pnpm build`                     |         0 | Eight uncached build tasks passed                                     |
| `pnpm test`                      |         0 | 72 unit and 8 architecture tests passed                               |
| `pnpm test:integration`          |         0 | 54 PostgreSQL/API cases and 11 safety cases passed across eight files |
| `pnpm audit --prod`              |         0 | 0 known production advisories                                         |
| `pnpm audit --audit-level=high`  |         0 | Two moderate, zero high and zero critical                             |
| `git diff --check`               |         0 | No whitespace errors                                                  |

The new tests add 12 PostgreSQL/API cases and 11 safety cases to the original 122. Existing migration replay, no-drift, permission, RLS, audit, and financial-math coverage passed. The database fixture in the prior control mapping race now sets its required control flag so the race still starts from an otherwise eligible account.

An earlier uncached Windows typecheck exposed concurrent Prisma generation by the database build and typecheck tasks. The Turbo database typecheck now depends on its build. The final uncached rerun governs these results.

One integration rerun under concurrent image builds triggered the previous Docker availability check and skipped three suites. The check was removed so container startup failures surface as test failures. Skipped tests are excluded from the reported baseline.

## 14. Dependency security

The production audit returned zero known advisories. The registry reported two moderate advisories in the full tree at the time of verification. The high/critical gate passed. No package or lockfile upgrades were required.

## 15. Docker verification

The API and worker production image recipes rebuilt with exit 0. The local API image ID is `2c68fc4e7d05` and the worker image ID is `3a7ffba59351`. The final API image's embedded Migration 09 checksum matched the workspace file. In isolated local smoke tests, the API returned HTTP 200 for liveness and HTTP 503 for readiness with no PostgreSQL configured. The worker completed smoke-mode startup and graceful shutdown with exit 0.

## 16. Final local remediation checkpoint

The verified checkpoint uses the subject `fix(accounting): enforce mapped account eligibility and financial locking integrity`. The report's own commit identifier is resolved from Git history to avoid embedding a hash in the content that determines that same hash:

```text
git log -1 --format=%H -- docs/architecture/codex-phase-04a-final-remediation-report.md
```

The exact hash is recorded in the handover response. The migration files 01–08 and the staged file review were rechecked before committing.

## 17. Hosted migration plan

The revised runbook covers the Singapore development project `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`): fresh read-only project and Migrations 01–05 reconciliation, quiesced writes, strict TLS and restricted roles, same-snapshot encrypted archives, isolated pre-deployment restore, ordered execution of 06–09, catalog/privilege checks and synthetic financial smoke testing. The regression smoke includes blocked eligibility changes and subsequent audited mapping deactivation/replacement. Migrations 06–08 lack explicit transaction wrappers. The runbook requires catalog and history reconciliation if a migration partially applies or its outcome is uncertain.

Expected incremental provider cost is USD 0 within the existing Free plan limits. The plan lacks automated backups and PITR, so release recovery depends on the verified logical archives. [Hosted migration plan](../database/phase-04-hosted-migration-plan.md) · [Supabase pricing](https://supabase.com/pricing)

## 18. Remaining risks and blockers

- The hosted migration set, actual hosted archive/restore, hosted catalogs and Phase 04 smoke cases require separate deployment approval and execution.
- Existing inconsistent data will stop Migration 09. If the hosted preflight finds it, review the affected records and authorise audited remediation before attempting release. An uncertain migration outcome requires operator reconciliation.
- The Phase 05 posting acceptance tests remain future work. PostgreSQL may detect deadlocks outside the verified current lock order, so execution paths must preserve the documented retry boundary.

## 19. Outstanding accountant decisions

All eleven professional decisions `ACC-01`–`ACC-11` remain open: reporting framework, year-end, currencies, production COA, presentation and principal/agent policies, control mappings, closing calendar and posting overrides, numbering, rounding, FX policy and approval thresholds/segregation of duties. Actual company posting remains gated on qualified accountant approval, internal sign-off and the future posting engine. [Decision register](../accounting/phase-04-accounting-decision-register.md)

## 20. Final readiness verdict

**PASS — Local financial integrity verified; ready for approval of hosted Migrations 06–09.** This verdict applies to local development. Hosted Supabase was not contacted or changed. Phase 05 awaits separate authorisation.
