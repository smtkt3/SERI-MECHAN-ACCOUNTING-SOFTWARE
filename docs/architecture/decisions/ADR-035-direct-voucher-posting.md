# ADR-035 — Direct entry of confirmed vouchers

**Status** Accepted for the existing synthetic localhost company on 14 December 2026. The owner requested removal of separate voucher and invoice approvals after reviewing this decision.

## Context

The owner requested one-step posting for confirmed vouchers. Phase 06 separates creation, review, submission, independent approval and execution. ADR-032 and ADR-034 cover confirmed ticket sales and their linked collections only. Neither authorises an operator to approve an arbitrary journal.

## Decision

The local synthetic rule is installed explicitly against an independently approved company policy version. No operator signs on behalf of another person. The rule, operation, resolved journal, source and actor identify the authority. For the synthetic company only, the owner authorises illustrative dedicated receivable, income, cost, payable and tax accounts for confirmed invoice entries. Apply those mappings directly with no additional approval screen. These fixtures represent confirmed gross sales on credit and separately entered tax. Payment reports are informational only. This is not a recognition election or accountant sign-off for any real company.

Permit Save & Post for new Contra, Payment, Receive and ordinary Journal Vouchers under an independently approved, revocable company policy. Require explicit enabled voucher kinds, eligible staff roles, effective dates and the existing create and post permissions. Preserve company scope, authentication policy and backdate permission. An operator cannot supply or act as the independent approver. The policy authority must verify and bind the exact command and resolved effects for each posting, including the initiator, company, voucher kind, policy version and operation ID.

Use the central accounting engine. Check the open period, posting accounts, control-account restrictions, exact balanced amounts and voucher-specific restrictions before committing. Commit the source document, sequential number, journal, immutable evidence and outbox together. Reconcile uncertain commits by operation ID. A rejected post must leave inputs available, with no silent draft or consumed number. Refresh affected registers, balances and reports only after confirmed success. Provide print access to the posted record.

Keep existing drafts, approvals, posted history, opening entries, adjustments, reversals, specialised supplier payments and linked ticket collections on their current workflows. No retrospective posting. If direct entry is unavailable, identify the reason and keep any draft action explicit.

Hotel and Incentive Invoices may post only with explicit finance-approved recognition and account mappings for each invoice type. Capture the relevant counterparty and evidence for any settlement. A reported payment checkbox alone cannot create a cash movement. Prevent duplicate recognition of linked transactions. Do not infer tax rates, cost accounts, payable accounts or recognition policy from labels.

Quotations save and remain revisable without a ledger entry. Tax Invoices can be issued only through a configured issuance workflow with confirmed evidence, separate from saving a draft or preparing it for review. Never represent a draft or sandbox response as a live issuance. This scope authorises no external submission.

## Acceptance

Use disposable PostgreSQL to verify each enabled kind, duplicate and concurrent submissions, rollback, stale or revoked authority, cross-company denial, closed periods, restricted accounts and lost-response reconciliation. Compare journal lines, totals, balances and applicable cash reports. Validate print actions and unchanged legacy workflow behaviour. Keep the same localhost URL, ports and data. Any hosted rollout is separate.
