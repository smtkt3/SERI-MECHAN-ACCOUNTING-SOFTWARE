# Phase 06 hosted development migration plan

Phase 06A completed the authorised deployment to `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`) on 29 November 2026. The Phase 05B hosted checkpoint recorded 12 complete migrations, 37 application tables and 33 forced-RLS tables. Phase 06A captured and restored a fresh encrypted dual-archive snapshot of that 12-migration state before deploying. The nine-migration Phase 04A snapshot remains the earlier Phase 05B recovery point. [Phase 06A hosted report](../architecture/phase-06a-hosted-deployment-report.md) · [Phase 05B hosted report](../architecture/phase-05b-hosted-deployment-report.md)

## Exact migration manifest

| Order | Migration directory                             | SHA-256                                                            |
| ----- | ----------------------------------------------- | ------------------------------------------------------------------ |
| 13    | `20261129060000_phase06_manual_workflow_ledger` | `54c2ebda40dc6cc5df403dfc2a001b4587ab28ab1e3d41913836f60e36f30f80` |

The reviewed Phase 06 implementation checkpoint was `66e4bacf64fae2d6fd30808c48a7a0c0f02a906a`. Both the checkout and the production API image matched the 13 migration hashes. The Phase 05 source verified all predecessor bytes. For an environment with the reviewed migration already applied, reconcile its checksum and catalog and run the verification steps.

## Preflight and recovery gate

1. Verify project identity, the exact 12 finished checksums, Prisma schema parity, catalog, effective privileges, and no failed or pending migration outside the manifest. Use separate runtime, migration and backup roles over TLS hostname and CA verification on port 5432. Confirm resource headroom and keep ERP writers quiescent.
2. Use PostgreSQL 17 and the full-visibility backup role to dump the 12 ERP schemas and Prisma history in one exported read-only snapshot. Keep the exporter open until both custom archives finish. Encrypt the archives and keep recovery material outside Git. Supabase Auth, Storage and cluster role credentials have distinct recovery procedures.
3. Restore those actual archives into a clean isolated PostgreSQL 17 instance with the provider role references and restricted ERP roles. Preserve ownership and ACLs. Compare all history checksums, per-table counts and digests, catalog, RLS, privileges, current existing journals, audit/outbox and monetary balances. Rehearse Migration 13 on the restored copy and compare expected changes. Reconcile live data immediately before DDL.
4. With the new workflow routes unavailable to hosted callers, execute `pnpm prisma:migrate:deploy` once using the restricted migrator. Migration 13 is an explicit transaction with an eight-second lock timeout and a 60-second statement timeout. If it fails or the response is lost, reconcile actual migration history and catalog before any retry. After a proven complete rollback and correction of its cause, use the documented Prisma rolled-back recovery path only if authorised. An uncertain result is a deployment hold.

## Verification and activation boundaries

Phase 06A confirmed 13 finished migration checksums, 12 ERP schemas, 42 application tables, 38 forced-RLS tables and zero Prisma schema diff. The upgraded restore supplied the reference for the five new company-scoped tables, immutability and transition triggers, ledger-version increment and scoped read privileges. It also covered issuer and engine ownership, fixed search paths, execution grants, backdate and ledger-read roles, and the selected executor at finalisation. Legacy authorisations retain the original preparer binding. All pre-existing hosted data reconciled against the backup and the expected permission-catalog changes.

Check application liveness and readiness using the reviewed image locally against the approved development database. Exercise authenticated scope and denial cases with established test identities only when separately authorised. Positive issuance and posting remain local until genuine professional configuration, authorised roles and verified AAL2 are available. Keep service principals, relay execution and actual company posting unavailable. All `ACC-01`–`ACC-11` decisions remain open.
