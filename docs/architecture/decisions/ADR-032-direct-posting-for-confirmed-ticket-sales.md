# ADR-032 — Direct posting for confirmed ticket sales

**Status** Accepted by the project owner on 8 December 2026.

## Context

Ticketing → New Receipt assigns a receipt number when staff submit a ticket sale. The Phase 08 workflow then requires a separate accounting review, approval and finalisation. Seri Mechan staff use New Receipt to enter tickets they have already confirmed. The requested outcome is a single Submit action that posts eligible sales and shows their accounting balances immediately.

## Decision

Enable direct posting for new, manually entered original ticket sales in an authorised legal company. The existing receipt form remains the entry point. For an eligible sale, Submit commits the receipt number, posted journal, ticket occurrences, customer receivable and supplier payable atomically. The saved receipt opens in Posted status when the commit succeeds.

Use an effective-dated company policy authorised once by an independent finance approver at AAL2. The policy identifies the eligible issuing branches, purchase sources, posting rules and permitted staff roles. Finance can revoke it. Use a dedicated accounting service identity to issue independent, exact-command authority for each eligible post under that policy. Bind the policy version, initiating staff member, service identity, receipt revision, confirmation evidence and resolved journal digest in the audit trail. Verify policy and staff eligibility in the posting transaction.

Resolve the supplier and settlement reference through the approved purchase-source configuration and confirmed ticket evidence. Use the existing central accounting engine, authorised mappings, open-period checks, credit limits, duplicate-ticket checks and exact decimal arithmetic. If any requirement is missing or fails validation, return a specific reason on the form and preserve entered values. Reconcile uncertain results with the original operation ID before allowing a retry.

Customer payments use the Receipt Voucher workflow. An entered intended collection stays available for that voucher. Collected and Balance reflect posted allocations.

## Scope and release checks

- Apply the policy to new manual original ticket sales only. Existing pending receipts, imported drafts, vouchers, refunds and manual journals use their respective workflows.
- Verify the successful Submit, immediate statement and dashboard visibility, duplicate and concurrent submissions, atomic rollback, and reconciliation after a lost response against disposable PostgreSQL.
- Verify rejection of expired or revoked policy, closed periods, missing supplier rules, ineligible staff, foreign company data, and existing draft and payment commands. Preserve audit history and tenant isolation.
- Company finance confirms the effective source rules and accounting mappings before activation. Verify the production target and recovery point before applying a migration.

## Activation

Use the existing versioned Financial Configuration workflow to submit and independently approve the `ticketDirectSaleV1` policy. The approved version must also contain the company’s `ticketingV1` recognition and account configuration. The direct-sale terms contain `enabled: true`, `branchIds`, `roleCodes` and a `sources` object keyed by Source Info IDs. Each source maps to an active `supplierId` and uses `reference: "confirmed_ticket_digest_v1"` to derive an internal reference from the source, PNR and issued ticket identifiers. An authorised finance approver can revoke direct posting by approving a replacement with `enabled: false`. The first activation requires an open accounting period and eligible posting accounts and controls.
