# Phase 06 hosted development migration plan

The next hosted deployment targets `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`) and requires separate authorisation. Phase 06 work is local. The Phase 05B hosted checkpoint recorded 12 complete migrations, 37 application tables and 33 forced-RLS tables. Its retained backup is the **pre-deployment nine-migration Phase 04A snapshot**. Phase 06 requires a fresh encrypted backup of the then-current database and verification of an isolated restoration from those exact archives. [Phase 05B hosted report](../architecture/phase-05b-hosted-deployment-report.md)

## Exact migration manifest

| Order | Migration directory                             | SHA-256                                                            |
| ----- | ----------------------------------------------- | ------------------------------------------------------------------ |
| 13    | `20261129060000_phase06_manual_workflow_ledger` | `54c2ebda40dc6cc5df403dfc2a001b4587ab28ab1e3d41913836f60e36f30f80` |

Pin the reviewed Phase 06 local checkpoint before execution and verify the application image and its embedded 13 migration hashes. Use the current Phase 05B source to verify all predecessor checksums. An environment that already has the reviewed migration follows the verification steps.

## Preflight and recovery gate

1. Verify project identity, the exact 12 finished checksums, Prisma schema parity, catalog, effective privileges, and no failed or pending migration outside the manifest. Use separate runtime, migration and backup roles over TLS hostname and CA verification on port 5432. Confirm resource headroom and keep ERP writers quiescent.
2. Use PostgreSQL 17 and the full-visibility backup role to dump the 12 ERP schemas and Prisma history in one exported read-only snapshot. Keep the exporter open until both custom archives finish. Encrypt the archives and keep recovery material outside Git. Supabase Auth, Storage and cluster role credentials have distinct recovery procedures.
3. Restore those actual archives into a clean isolated PostgreSQL 17 instance with the provider role references and restricted ERP roles. Preserve ownership and ACLs. Compare all history checksums, per-table counts and digests, catalog, RLS, privileges, current existing journals, audit/outbox and monetary balances. Rehearse Migration 13 on the restored copy and compare expected changes. Reconcile live data immediately before DDL.
4. With the new workflow routes unavailable to hosted callers, execute `pnpm prisma:migrate:deploy` once using the restricted migrator. Migration 13 is an explicit transaction with an eight-second lock timeout and a 60-second statement timeout. If it fails or the response is lost, reconcile actual migration history and catalog before any retry. After a proven complete rollback and correction of its cause, use the documented Prisma rolled-back recovery path only if authorised. An uncertain result is a deployment hold.

## Verification and activation boundaries

Expect 13 finished migration checksums, 12 ERP schemas, 42 application tables, 38 forced-RLS tables, and zero Prisma schema diff. Check the five new company-scoped tables, immutability and transition triggers, version increment and scoped read privileges. Check the issuer, engine, fixed search paths, execution grants, backdate and ledger-read roles, and the selected executor at finalisation. Verify old journals, approvals, lines, reversals and evidence against the backup. Previously issued receipts retain the original preparer binding. Existing financial amounts and document numbers stay authoritative across the upgrade. Verify Data API denial, no direct runtime posting or receipt-table writes, and no unintended hosted Auth changes.

Check application liveness and readiness using the reviewed image locally against the approved development database. Exercise authenticated scope and denial cases with established test identities only when separately authorised. Positive issuance and posting remain local until genuine professional configuration, authorised roles and verified AAL2 are available. Keep service principals, relay execution and actual company posting unavailable. All `ACC-01`–`ACC-11` decisions remain open.
