# Phase 08 migration and future hosted deployment plan

Migration 15 is `20261130080000_phase08_ticketing_and_collections`. SHA-256 is `0ea64bee4bc0ea6deadd3b3a9cc109939fd441e6bcb0bf8c10a2dac8c767d711`. The release preserves historical Migration 01–14 bytes. It adds scoped ticketing, configuration, open-item and audit tables. It leaves existing business records and role memberships in place. A narrow source validation branch in the existing posting engine handles the new controlled business sources.

## Hosted change gates

1. Obtain explicit approval for the target development project and migration window. Confirm the target against the last approved Phase 07A report and check all 14 completed migration IDs and checksums, role properties and catalog. Use the authorised direct or session endpoint on port 5432 with verified TLS and the approved CA. Identify the application image, migration hash and compatibility checks.
2. Produce a fresh encrypted hosted backup with the reviewed backup identity. Capture authoritative table digests, journal, approval, reversal, numbering, allocation and outbox counts as applicable, and grants and policies. Restore the same snapshot into isolated PostgreSQL 17 and reconcile it at the starting schema. Keep the backup and credentials outside source control.
3. Apply Migration 15 in the isolated restore as the restricted migrator using the existing deployment entry point. Review migration hashes, catalog and Prisma parity, forced RLS and denied direct runtime access. Verify historical journals, approvals, reversals, numbering, audit and outbox are preserved. Exercise the complete synthetic workflow in an isolated database. Review any existing control balances with insufficient legacy open-item coverage.
4. When gates pass, deploy the reviewed SQL once under the existing allowlist and verified TLS. Confirm all 15 checksums, zero drift, matching grants and catalog, and unchanged historical evidence. Verify readiness and scoped report access on a local or separately approved staging application. Record actual results.
5. Obtain explicit permission for hosted test financial posting or hosted account changes if either is required. Real roles, approved company policy, mapped accounts and professional sign-off remain controlled operational decisions. Keep any public application rollout subject to separate approval.

Stop on a migration, verification or authorization failure. Inspect authoritative migration history and the exact target before any retry. If a migration fails, use the established Prisma failed-migration procedure backed by the rehearsed restore and an approved recovery decision. Never reset a shared database or deploy migrations on application startup. After successful use of the source tables, retain financial evidence and prefer an approved forward correction. A destructive recovery or restoration requires incident authorisation and an assessment of intervening activity.

This Phase 08 checkpoint is local. Its [business and metric contract](../accounting/phase-08-ticketing-contract.md) defines the source and reconciliation boundaries. The [Phase 07A hosted report](../architecture/phase-07a-release-verification-report.md) records the last observed hosted baseline.

## Master Entry follow-up

Migration 16 is `20261130133000_phase08_master_entry` with SHA-256 `7cc15e87aa3104f0624589a41c7a87fbd2d4c73c91494617fc3b30940757303d`. It adds scoped route, source, sector and carrier references. Existing agent management reuses the customer subledger party records. New ticket revisions can retain a reference and its company-scoped name and sector. Existing revisions keep their original values. The new catalog captures the creator and operation identity and uses the existing master-management MFA policy.

For any future authorised hosted rollout, rehearse Migrations 15 and 16 in order on the restored 14-migration backup. Verify both hashes, existing data digests, and denied direct access to the new catalog. Hosted development has no Master Entry migration from this follow-up.
