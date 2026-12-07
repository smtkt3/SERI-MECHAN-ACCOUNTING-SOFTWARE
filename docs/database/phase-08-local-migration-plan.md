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

## Ticket Compare follow-up

Migration 17 is `20261130155000_phase08_ticket_compare` with SHA-256 `efc8261e686f0cafc9cea67a279d83c53bab31c0e85bcdeb4ad90a23a98f69b5`. It adds one scoped read function over posted ticket occurrences and their immutable revisions. The function requires company ticketing read and cost permissions and grants execution to the runtime role. The local comparison imports files in the browser.

Rehearse Migration 17 after Migration 16 on an isolated restore before any separately authorised hosted change. Verify the function owner and grants, scope and cost-access denials, and posted row costs against their frozen revisions.

## Sale receipt register follow-up

Migration 18 is `20261130170000_phase08_sale_receipt_register` with SHA-256 `1980c6fc7f182f012f8739e0001cc1e116b461a509edee9b01303a8cc6628dfc`. It adds the scoped read function for filtered ticket sales and their posted collection balances. It uses the existing posting, numbering and allocation data. Rehearse it after Migration 17 in an isolated restore and verify its runtime grant, scope enforcement, separate cost and contact permissions, and balance projections before any separately authorised hosted change.

## Sabre imports follow-up

Migration 19 is `20261130180000_sabre_imports` with SHA-256 `1c18332b037275a77f8735f6b43e02bef8b2637f2263e64d5be9ce1c83f17a8d`. It adds forced-RLS source observations and original-sale claims in the integration schema, a restricted ticketing gateway and a revision guard. The application runtime executes the travel-schema gateway. A local populated restore upgraded with unchanged financial data fingerprints and zero Prisma schema drift. Hosted migration review must cover the financial transaction lock, exact issuer and number provenance, eligibility for draft creation and the separate diagnostic permission. [Booking integration contract](../accounting/sabre-import.md)

Migration 20 is `20261130191000_sabre_ens` with SHA-256 `11cc0f5adad7d8b2cfd29871f1aabd4e76a9d20ab80c2b283e4a556553253563`. It adds the scoped notification queue and travel-schema gateway. The populated local upgrade preserved ticket, journal and allocation fingerprints with zero Prisma schema drift. Hosted rollout requires a reviewed callback binding, a verified relay identity and a separate hosted migration approval. [ENS setup](../accounting/sabre-ens.md)

Migration 21, `20261130203000_sabre_iur`, adds the company-scoped IUR inbox and original sale draft link. A disposable upgrade from Migration 20 preserved all five ticket documents and their revisions. Prisma reported zero schema drift. Rehearse on a hosted backup before a separately authorised rollout. [Office IUR intake](../accounting/sabre-iur.md)

Migration 22, `20261130214000_ticket_refunds`, adds the scoped refund draft gateway and append-only revisions with references to posted ticket sales. A disposable upgrade from Migration 21 showed zero Prisma schema drift. [Refund register and drafts](../accounting/phase-08-ticketing-contract.md#refund-register-and-drafts)

Migration 23, `20261130223000_ticket_refund_compare`, adds the scoped read gateway for refund comparison using existing refund revisions and ticket occurrences. [Refund Compare](../accounting/phase-08-ticketing-contract.md#refund-compare)
