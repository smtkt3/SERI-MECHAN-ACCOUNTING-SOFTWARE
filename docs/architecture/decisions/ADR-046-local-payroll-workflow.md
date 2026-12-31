# ADR-046 — Payroll accrual and settlement for MY and BD

Accepted for local implementation and rehearsal on 16 December 2026. A shared payroll workflow uses the company's verified country profile and base currency. Each country has its own effective-dated contribution and withholding configuration. Local approval of this feature authorises synthetic rehearsals. It establishes no company accounting policy, statutory eligibility or professional sign-off.

The current country configurations support wage-based contribution schedules or approved rates and documented certified withholding results. PCB and Bangladesh employment withholding amounts reference the applicable authority worksheet or qualified specialist calculation. An excluded statutory item requires a recorded applicability reason. No illustrative amount may become an approved statutory default. A distinct authorised reviewer records the professional review reference before the configuration is usable.

Payroll rights are independent of workspace, staff-management and general ledger rights. A preparer creates a fixed run snapshot. An independent payroll approver checks and posts the accrual through the central journal gateway. A different authorised treasury user records bank settlement against external evidence. The workflow records cleared bank movements. Payroll account mappings must be approved and use dedicated, eligible posting accounts. The general ledger contains company or branch totals without employee names or identifiers. Country gate and company financial configuration apply at posting. A late accrual can use the current open posting date while keeping the original earnings month. An earlier accounting date requires the existing backdate permission and an audit reason.

Commission is calculated on approved employee-linked receipts using the immutable receipt preparer. The agreed local demonstration uses posted ticket selling value less supplier cost and adjusts for posted refund gross less supplier credit. A negative commission base is visible and does not reduce base wages. The signed commission rate and source IDs are retained with each calculation.

Keep the Malaysia preview on port 4866 and Bangladesh on port 4868. Use disposable databases for live-ledger simulations. Bangladesh's installed walkthrough remains non-posting and company books hold no rehearsal records.

## Local MY and BD amendment · approved 27 December 2026

One independent payroll reviewer can approve and post the accrual directly. Before posting they may instead request one named additional payroll reviewer. The request is bound to the same company, branch and immutable snapshot. The requester, preparer and assigned reviewer must be distinct. Only the named reviewer may confirm a referred accrual. Both review steps retain identity, time and decision evidence. Return for correction closes the pending snapshot without posting or deleting it. A replacement needs a new preview, submission and decision. Rejection is final for that run. Settlement continues to require separate treasury evidence and excludes everyone in the approval path.

Payroll tasks are scoped, read on demand and refreshed in the workspace. No salary information is shown in notification counts. No new user grants, external emails or hosted changes are part of this amendment.
