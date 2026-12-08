# ADR-030 — Password-only Master Entry drafts

**Status** Accepted for ordinary fiscal-year drafts on 8 December 2026. The owner explicitly requested a permanent removal of authenticator prompts from Master Entry after reviewing the proposal for a time-limited 2027 draft exception.

## Decision

An existing verified sign-in and the company-scoped fiscal-year management permission are sufficient to create an ordinary fiscal year in draft status. This is a permanent operation policy independent of the HQ directory rehearsal. The financial-year creation use case evaluates assurance after validating the request so it can require AAL2 for initial transition years. The permission-level default continues to require AAL2 everywhere else it is used.

Draft creation keeps the calendar lock, overlap validation, company isolation and financial-configuration audit inside the existing transaction. The body cannot set the year status or create periods. The existing AAL2 rules apply to initial transition years, year status changes, period generation and posting. Other Master Entry changes that affect active financial configuration or protected data follow their current controls.

## Verification

Use isolated PostgreSQL to verify ordinary draft creation through the signed-in workspace and to check AAL2 denial for an initial transition year, opening a year and generating periods. Cover missing permission, the existing overlap check, and draft readback. The production smoke check reads the deployed version and verifies reachability without creating a fiscal year.
