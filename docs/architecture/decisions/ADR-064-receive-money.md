# ADR-064 — Multiple receiving accounts on a general receipt

**Status** Approved by the owner on 28 December 2026 for the local Malaysia and Bangladesh demo companies only.

The general cash voucher guard currently requires exactly one debit for a receive voucher. The register assumes one receiving account and uses the largest debit as the amount. The existing ticket collection and advance commands already accept multiple verified receiving accounts.

## Decision

The migration enables no companies. A company-scoped installation record enables the extended guard. The API exposes this capability through receive-options. Absent access or a missing record keeps the original restriction.

Accept one or more eligible cash or bank debit lines on a new general receive voucher. Require distinct accounts, one base currency, positive exact amounts and a total equal to all credit lines. Keep one operation, one workflow, one voucher number and one atomic journal through the existing posting service. Payment vouchers retain the one funding account rule. Preserve period checks, control account exclusions, approvals, read scopes, immutable history and reversal processing.

The register must sum the debit lines, show all accounts and return one row per voucher even when filtered by a single account. Saved drafts must round-trip each debit. Each cash book, bank review and print view must show the correct portion. Decline the whole submission if one line fails. Never substitute a sequence of independent postings.

Verify against disposable PostgreSQL in both editions before activating on demo installations. No hosted, HQ or other company rollout is proposed.

## Operating the local demos

In Collections, open Receive Money and select General receipt. Choose the first cash or bank account. Use Split cash and bank to enter the other accounts, amounts and references. The first account receives the remainder. Each part must be positive, and MYR and BDT amounts must be valid to the cent. Each receiving account can appear once. Receipt lines describe the payers and the credits. Staff can save a draft or post when the company's existing rules permit it.

For a ticket, use Ticket collection, Customer collection or Agent collection. Apply open receivables there. The separate advance workflow retains its mapped liability and the cheque workflow retains its clearance controls. A receipt template remembers an account pair for the current browser session. Payment evidence stores a verification code in the general voucher reference. Retain the source file separately.

The register shows one row with all receiving accounts and the full amount. To see one portion, open the posted journal or that account's ledger. Old links to both voucher registers remain valid.

## Verification

The migration creates an empty installation table protected by company scope. Only the installer writes this table. The runtime can read the current company's flag. Unconfigured companies retain the single-account rule.

Run `tests/browser/receive-money-rollback.sql` on disposable restores named `sm_qa_money30_my` and `sm_qa_money30_bd` with psql variables `tenant` and `company` matching the synthetic fixtures. The test requires the demo administrator, configured direct voucher rules, an open test period and fixture accounts 1011, 1111 and 4111. It checks disabled access, invalid splits, duplicate submission, the posted journal and account-filtered totals inside one rolled-back transaction.
