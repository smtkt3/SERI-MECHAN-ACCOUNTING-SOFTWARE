# Phase 05B hosted development deployment plan

The authorised target was Singapore Supabase project `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`). The unrelated school project `pkfvrkrfwrmtxeeaxzsg` was outside the deployment. On 29 November 2026, Phase 05B verified the fresh live backup restore, deployed Migrations 10–12, and reconciled all 12 hosted checksums. An environment already at the reviewed release follows the verification steps. [Execution report](../architecture/phase-05b-hosted-deployment-report.md)

## Starting state and exact order

Expect nine finished, checksum-matching migrations, no unresolved history, 12 ERP schemas and 31 application tables. Rebuild an isolated Phase 04A comparison from those nine files so Prisma and the SQL catalog check the correct starting schema.

| Order | Migration directory                                         | SHA-256                                                            |
| ----- | ----------------------------------------------------------- | ------------------------------------------------------------------ |
| 10    | `20261129050000_phase05_journal_and_posting_evidence`       | `883cf6a94f2798672adb380653420bcfaa31b95df32c66d882ab7db4548259b9` |
| 11    | `20261129050100_phase05_posting_integrity_and_gateway`      | `c387b2e8ece436e682d2682a98db033efd25e55b893e9a593a88457ab5876d5e` |
| 12    | `20261129050200_phase05a_bind_approved_effect_and_evidence` | `ce445ac328c4e91e3b93053f24c72f4beeb7d1f312a50dcbf34bb819f6ab5dd6` |

Migration 10 creates six company-scoped tables with composite keys and forced RLS. No runtime table access or posting function is available at this point. Migration 11 adds the scoped gateway and replay functions, checked runtime execution, company-scoped SELECT on journal headers, lines and financial posting audit, and restricted owner policies for financial configuration. It updates four permission descriptions. Migration 12 adds the approval effect digest and validates that audit and outbox evidence match the journal. It adds no runtime table grants and exposes no receipt issuer. The internal digest function is owner-only.

## Preflight and backup gate

1. Pin the reviewed local checkpoint and verify its manifest. Check project identity, PostgreSQL 17, strict TLS and the port 5432 direct or session connection. Confirm role attributes and grants, all nine live migration checksums, the Phase 04A catalog, current synthetic data, available storage and quiescent ERP writes.
2. Take a fresh encrypted full-visibility backup of the current hosted Phase 04A database. Capture the 12 ERP schemas and `public._prisma_migrations` from the same exported read-only snapshot. Keep both archives, hashes and protected recovery key outside Git.
3. Restore both new archives into a fresh offline PostgreSQL 17 database. Verify all nine history rows, table digests, ownership, policies, custom constraints and restricted role access. The archived Phase 03A snapshot and local twelve-migration verification are separate evidence. Reconcile the live source with the verified snapshot immediately before deployment.
4. Use the restricted `erp_migrator` with `prisma migrate deploy`. Each reviewed SQL file uses an explicit transaction, an eight-second lock timeout and a 60-second statement timeout. Keep the Phase 05 application and writers paused until all three migrations are confirmed. Preserve logs without connection strings.

## Interrupted deployment

Record Prisma exit state and the matching history rows with names, hashes, finish and rollback status. Check the actual catalog and effective role access before taking another action. A finished Migration 10 with absent Migration 11 must show all six protected tables and no gateway functions. Failed Migration 11 should roll back its DDL and permission description changes. A finished Migration 11 with Migration 12 absent lacks the effect binding and strengthened evidence check. Keep posting unavailable and verify there are no approval receipts before continuing.

In the disposable rehearsal, a fault on Migration 11's final permission update left a failed history row and restored the Migration 10 catalog and business data exactly. After identifying and removing the fault, the review marked only that failed attempt rolled back with Prisma and redeployed the original bytes. Use that recovery only after positive history and catalog evidence that no SQL effects persisted, after the cause is corrected, and with separate approval for hosted recovery. If a migration finished, do not reapply it. If outcome or state remains unknown, hold deployment and compare to the backup in isolation. Never mark a failed migration applied based on an assumed outcome.

## Post-deployment verification

Expect 12 finished checksums, 12 ERP schemas, 37 application tables and 33 forced-RLS tables. Verify Prisma status and zero diff. Compare SQL catalog ownership, the deferred journal check, immutable triggers, the exact execution and table grants, lack of runtime approval issuance, and the empty ledger and outbox. Recheck Phase 04A controls, membership scope and Data API denial for all ERP profiles with the approved development identities. Application health and readiness must succeed with the proposed packaged image.

The positive journal, multi-currency, full-reversal, lost-commit and concurrent posting scenarios remain locally verified. The hosted smoke used real synthetic sign-ins to check scoped reads, application denials and financial configuration readiness. All six ledger and evidence tables stayed empty. An unissued approval ID stopped at the application permission guard. Gateway receipt and profile enforcement coverage remains local until there is an authorised AAL2 posting identity and genuine receipt issuance.
