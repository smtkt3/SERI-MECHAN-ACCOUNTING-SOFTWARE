# Credential-backed HQ candidate

[HQ sign-in](https://127.0.0.1:4866/sign-in) uses the credential-backed installation's PostgreSQL volume, Supabase Auth database and local certificate. The verified preview release is retained for rollback. HTTP requests on port 4866 redirect to HTTPS. The ERP database uses loopback port 54866 and the gateway keeps its internal Auth and API routes on port 54871. Its Docker Compose project is `seri-hq-private`.

## Sign in

In PowerShell 7, open the repository directory and run the following command in your own interactive Windows session.

```powershell
.\infrastructure\deployment\local-hq\Candidate.ps1 -Action ShowPassword -Username hq-admin
```

The password appears in a local dialog. Enter `hq-admin` on the HQ sign-in page. Passwords for this installation and the installer credential are encrypted for the Windows user who created it. The installation directory is `%LOCALAPPDATA%\Seri Mechan Accounting\HQ Credentialed`.

Open the sign-in page in the prepared Firefox profile. Run the following command from the same directory.

```powershell
.\infrastructure\deployment\local-hq\Browser.ps1 -Action Open
```

The profile has its own Firefox certificate store for the candidate's public `candidate-root.crt`. Windows and your normal browser profiles keep their existing trust settings. On a fresh installation, `Browser.ps1 -Action Prepare` initializes that store. Keep `instance.dpapi` private.

## Start and verify

Use the following commands in order from the repository directory. The application images use the repository Dockerfiles. Compile them one at a time on a small Docker Desktop installation.

```powershell
docker --context desktop-linux build -t seri-hq-candidate-api:20261207 -f infrastructure/docker/api.Dockerfile .
docker --context desktop-linux build -t seri-hq-candidate-web:20261207 -f infrastructure/docker/web.Dockerfile .
.\infrastructure\deployment\local-hq\Candidate.ps1 -Action Infrastructure
.\infrastructure\deployment\local-hq\Candidate.ps1 -Action Migrate
.\infrastructure\deployment\local-hq\Candidate.ps1 -Action Provision
.\infrastructure\deployment\local-hq\Publish-Localhost.ps1
.\infrastructure\deployment\local-hq\Candidate.ps1 -Action Verify
.\infrastructure\deployment\local-hq\Candidate.ps1 -Action Inventory
```

`InstallerCheck` verifies the password-authenticated, non-superuser `erp_migrator` role. Use `-Action Installer` from your own terminal to open that session. `Inventory` runs a read-only transaction against the candidate and counts companies, branches, fiscal years, refund drafts, journal entries and journal lines. The installation binds public listeners to Windows loopback.

## HQ workspace access

`Candidate.ps1 -Action GrantWorkspace` reconciles the audited company assignment for `hq-admin`. It opens the ticketing registers, receipt-voucher workspace, Master Entry and travel dashboard. Asset Info and the ledger-backed Due List use the existing company ledger read capability. Ticket approval and posting require separate roles. The walkthrough remains available in Settings for sample activity.

`Candidate.ps1 -Action GrantEntry` applies the separately authorised HQ company role to `hq-admin` for Master Entry, fiscal-year and draft-period setup, and ticket drafts. Asset Info uses the app's shared draft-journal permission. Existing MFA and independent approval gates apply.

Use **Settings → Client walkthrough → Open demo dashboard** for the read-only sample charts, ticket summary, split payments, refunds and due list. The walkthrough ends the staff browser session and uses sample records bundled with the web app.

## Finance handoff

The installer provisions a single MYR company named Seri Mechan Travel and one HQ branch. It links the verified administrator identity to the company administrator role. The replacement owner uses `FinanceOnboard` once for the verified `preparer` and `checker` identities. The preparer's company assignment expires one hour after issue. The checker can independently approve only a submitted refund posting policy. The built-in Approving Officer includes ledger access. The [replacement finance review file](../../../docs/handover/HQ_REPLACEMENT_FINANCE_REVIEW.json) identifies this installation and contains both role requests, the FY2026 calendar and the commercial refund proposal. The [accepted onboarding decision](../../../docs/architecture/decisions/ADR-026-local-hq-finance-onboarding.md) records the current delegation limits and acceptance checks.

Run `Candidate.ps1 -Action PrepareDrafts` with the preparer present. Opening `Prepare-HQ-Drafts.cmd` starts a visible, private Windows terminal. It verifies their authenticator and the app saves and reads back FY2026, twelve monthly draft periods and the commercial refund proposal. A first-time enrolment requires the preparer's own authenticator. Run `Candidate.ps1 -Action FinishSetup` when the session ends, followed by `Verify` and `Inventory`. Re-running onboarding cannot renew the lease or restore a revoked role. Keep posting closed pending the signed opening balances. Candidate validation and switching port 4866 are separate operations.
