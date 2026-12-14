# ADR-036 — Owner-Managed Posting

**Accepted on 14 December 2026 by the project owner.**

## Decision

An owner may mandate direct posting for their own company without an independent finance approver. This is an explicit exception to the approval model in ADR-032, ADR-034 and ADR-035. All other companies retain their existing authority checks. The migration enables no company by default.

A restricted deployment prepares a version with a recorded deployment identity. The named owner authorises that version and the effective dates. Record the owner decision and the deployment separately. Never assign a second person or assert professional review. Keep professional approval unapproved, the professional reference empty and any unselected accounting framework or FX policy unconfigured. This authority covers base-currency operations only.

Pin the owner, version and allowed role to a private, append-only company rule. Only the named owner with the existing active role and permissions may use it. Revoke by appending an empty rule under the company lock. A missing, revoked, expired or mismatched mandate cannot issue fresh authority. Preserve the outbox, audit history, company isolation, period locks, existing authentication policy, exact amounts, duplicate checks, credit limits and atomic balanced journals. The central gateway still requires an exact per-command authority.

## Scope

New confirmed manual ticket sales, their automatic cash, bank or split payments, standalone Receipt Vouchers, supplier payments against posted payables, and new Contra, Payment, Receive and ordinary Journal Vouchers use the existing direct posting services. The decision grants no generic right to post arbitrary commands, approve drafts or backfill history. Only an explicit Save & Post request may post a standalone collection or supplier payment. Keep draft saves, imported records and corrections separate. No invoice, statutory, refund or reversal authority is implied.

HQ chose full sale recognition in 4111, tax-inclusive cost in 5111, supplier credit in 2111 for IATA KUL due on ticket date, and the existing receivable and cash or bank mappings. These are the owner's operating instructions for HQ alone. They do not establish a statutory reporting framework.

## Release checks

Rehearse the upgrade on disposable PostgreSQL. Check denial for a different actor, inactive rules and invalid commands, exact replay, split allocation and balanced journals. Verify localhost before publishing the identical source to GitHub. Apply the verified database release and check the Railway revision and available actions without entering test transactions into live books.
