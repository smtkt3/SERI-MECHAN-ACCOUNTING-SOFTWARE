# Ticket supplier links in local rehearsals

## Scope

The two synthetic company profiles can resolve a ticket source to the active supplier chosen in **Master Entry → Sources Info**. Check the payable in **Supplier Info**. A source's reference account is separate from the supplier's payable. Names never establish a binding.

Migration `20261226190000_ticket_source_readiness` enables the source checks. Automatic mapping requires a separate installation step. Run `LocalTicketSources.sql` with the installation migrator on the named local fixture only. The database, tenant, company, synthetic approval reference and approved policy ID must match. Enrolment is idempotent. A replacement policy requires a new review and enrolment. Existing explicit source rules always take precedence. The application runtime cannot enrol a company or change an enrolled policy.

Outside these local rehearsals, ADR-032 still requires an independently approved, effective source rule. A **Posting ready** label describes the source and supplier setup for today. Branch, staff permissions, entry date, accounting period and the rest of the posting checks still apply at submission.

## Rehearsal

Capture the local profile first. Use `CountryRecovery.ps1 -Action Verify -Profile <profile> -Snapshot <snapshot> -RehearseUpgrade -TestSourceLinks -TestGroups` on an isolated restore. The browser checks the running Sources Info page, then diverts the sample sale into a rollback-only PostgreSQL transaction. The fixture expects IATA KUL and IATA US BANGLA in MY and the two Dhaka test sources in BD. The test compares the supplier, payable account and journal amounts by booking. Use `-TestFlown` for the separate settlement and refund regression.

If an extra booking is highlighted, fix its source or supplier in Master Entry and use **Recheck sources**. The button refreshes configuration without re-submitting the receipt.
