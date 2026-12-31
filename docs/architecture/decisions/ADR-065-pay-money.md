# ADR-065 — Pay Money and split funding

Approved by the owner for the Malaysia and Bangladesh local demos on 28 December 2026. The owner explicitly requested split payments in one voucher for both payment types following the outbound decision proposed in the Pay Money review.

General and supplier payments may use distinct, eligible cash and bank accounts on one voucher. Enable only by a separate company-scoped installation flag. Preserve the original single-account restriction elsewhere and the independent ADR-064 receipt flag. One operation, one currency, positive exact portions, one approval scope and one balanced journal through the existing gateway. Reject the entire revision for an invalid funding leg. Never issue separate payment commands for parts.

Preserve supplier allocations, branch scope, posting date, available credit, approval routes, payment evidence and account eligibility. A split supplier payment may be fully corrected by reversing the exact original funding portions. Require a replacement for a changed split. Do not infer how to distribute a partial correction. Single-account corrections stay unchanged.

Keep historic links and permissions. Scheduled expenses, cheques and credit returns keep their source workflows. No new supplier advance posting policy or automatic credit application is authorised. Verify with isolated local synthetic data before enabling these two installations. No hosted or HQ activation.
