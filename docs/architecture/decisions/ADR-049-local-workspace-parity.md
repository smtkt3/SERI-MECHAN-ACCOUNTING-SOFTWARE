# ADR-049 — Shared local workspaces

17 December 2026. Local scope of the owner's request for shared functionality and navigation on Malaysia 4866 and Bangladesh 4868. This applies the existing architecture under ADR-043, ADR-045, ADR-047 and ADR-048. Hosted entitlements, subscription administration and production posting remain outside this scope.

## Shared screens and company boundaries

The two builds use one workspace, screen catalogue and set of permission keys. Edition data selects the display locale, time zone, currency examples, tax labels and branding. Verified company context still determines access, financial currency and the accounting day. Changing a browser value cannot select a different legal company or grant permission. The two installations keep separate identities, sessions and databases.

The Bangladesh walkthrough remains read-only. The local **Company records** relay and API recognise explicit method and path pairs from the same contract. The additional operations require the private development profile and `ERP_BD_LOCAL_WORKSPACE=1` at the API. With the flag off, the previous restrictions on journal writes still apply. The independent service and payroll gates, membership, company and edition checks, sensitive action verification, maker and reviewer separation and journal gateway remain in force. No staff role, posting policy or balance is provisioned by this change. The Malaysian proxy retains its own route allowlist.

## Local verification and limits

Use `tests/browser/workspace-editions.mjs MY --all-links` on the prepared local Malaysia profile. On Bangladesh use `Start.ps1 -Action TestUI` and `Start.ps1 -Action CheckVouchers` from the local deployment directory. Use disposable PostgreSQL for writes and ledger reconciliation. The installed workspaces must remain empty during navigation tests.

The eight Bangladesh Tax & VAT worksheets are temporary exercises. The Bangladesh payroll test fixture uses a technical framework value for compatibility. Its cash flow statement is a test working paper pending local finance review. No statutory filing, external provider activation or email delivery is enabled by the workspace changes.
