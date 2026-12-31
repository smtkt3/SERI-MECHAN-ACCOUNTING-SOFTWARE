# ADR-051 — Posting in the local Dhaka test company

17 December 2026. The owner selected matching Malaysia test behavior in the isolated Bangladesh company, with a labelled test source, supplier and account mappings. This decision extends the local administration check in [ADR-050](./ADR-050-local-bd-administrator.md). The shared engine and financial rules are unchanged.

## Scope

Only the installed Dhaka Travel Desk development company on 4868 qualifies. The installer verifies the local database, administrator assignments, active branch, edition, currency, time zone, original payroll test configuration and absence of ticket documents and journals. The walkthrough remains read-only. No user is granted an additional role by this command.

The installer versions the synthetic policy from the current Dhaka date, retaining the test identities and technical accounting framework from the prior fixture. The approval fields are fixture metadata. No human review, accountant approval or Bangladesh tax decision is represented by them. The profile contains no HQ owner policy. The local financial configuration event identifies the fixture installer. The installation event records the synthetic scope, user and eligible voucher kinds.

The initial sale policy links **BD-TEST-SOURCE** to **BD-TEST-SUPPLIER**. It uses the synthetic gross ticket revenue and supplier-inclusive cost fixture of ADR-032 and ADR-034. Cash and bank are mapped separately. The seven hotel and incentive mappings are separate from custom-service accounts. The administrator has the six configured standard voucher and invoice kinds of ADR-035. The existing actor binding for standalone receipt and supplier payment applies only to this administrator. No refund terms, live provider, new approval route or opening balances are installed. Required approvals, period checks, effective dates, identity assurance and independent payroll review still apply.

## Second supplier for the local multi-source rehearsal

The owner's additional local setup request authorizes `Start.ps1 -Action SecondSourceSetup` on the same empty Dhaka test profile. It adds **BD-TEST-SOURCE-2** linked to **BD-TEST-SUPPLIER-2**. The new version retains the first supplier, all account mappings and voucher choices. The installer checks the existing links and the new version on a repeat run. The effective date must be later than the previous version's first day. This action does not install refund terms or change staff permissions.

Run `tests/integration/receipt-multi-source-settlement.sql` with psql using `-f` only inside a network-isolated disposable restore. Keep `receipt-settlement-approval.psql` beside it. Use a snapshot whose policy began before the rehearsal date so the rollback can add temporary refund terms. On a one-source restore, optional psql variables `second_source` and `second_supplier` identify the pair to exercise. The test adds temporary approval rights for two reviewers, checks the inbox and final journals, then rolls back. It does not send email or make real bank transfers.

## Recovery and verification

PostingSetup is an explicit action. It uses two transactions with distinct database roles. The runtime creates the reference accounts and versions the test configuration. Only the installer publishes its exact source, supplier, cash and bank links and voucher rule. If publication fails, inspect the configuration event and current rule before resuming. A repeated run checks the version and existing identifiers. It refuses to replace conflicting setup or append a duplicate rule.

The browser comparison in `tests/browser/administrator-parity.mjs --screens` uses local sessions and inspects the installed screens without posting. The posting and reversal checks use disposable databases. Do not run write tests in the installed books. The Bangladesh local BSP settings accept only an inactive feed with a fixed placeholder reference and no parsing or retrieval. Supabase email delivery, live banking, tax filing and integration credentials are outside this local test.
