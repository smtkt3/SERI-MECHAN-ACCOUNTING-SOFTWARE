# ADR-056 — Local support inbox for the separate country editions

Approved by the owner on 22 December 2026 for local trials only. No hosted activation.

## Scope

The installed MY and BD workspaces do not share operator identities with the Desktop console. Keep staff requests under their authenticated ERP company and branch. Only messages explicitly submitted as support tickets may cross to the console. No chat forwarding, file uploads, journal access, client profile lookup, operator impersonation or accounting actions. Staff may see their own cases. Only current verified console owners and support executives may use the local support inbox.

## Local transport

Use each existing PostgreSQL installation over its existing IPv4 loopback port. As a narrow exception to the three-role baseline, provision a dedicated, revocable local login in each installation with no role inheritance, RLS bypass, schema creation or table access. Grant only schema usage and execution of a single support function. Never give the console an accounting runtime or database administrator password. The function may return support cases and append replies, internal notes and audited status changes only. Deny access for the ordinary runtime. Local credentials are random, distinct and kept outside the repository under Windows user protection. Do not alter grants on hosted profiles. No public endpoints or new port mappings.

The console rechecks the existing active operator role, session and MFA on every operation. Server configuration fixes both destinations. Keep any new server-only adapter outside the browser bundle. Disable by removing the local login and console configuration. Retain ticket history. Restoring a database requires re-enabling the local adapter separately.

## Other phases

Financial evidence remains in the existing private document workflow. Small inline text and screenshot messages are chat content only. Shared ERP records are permission-checked links. Read-only reporting, forecasts and local briefing previews use verified report data. No model, customer email or private chat transcript leaves localhost.
