# Bangladesh accounting · local walkthrough and company records

Open [Bangladesh accounting](http://localhost:4868) with username `bd-admin`. On the same Windows account that installed it, run **Copy Bangladesh Password.cmd** and paste the generated password. The administrator opens **BD test company**. Use test values only. Select **UI walkthrough** in the top bar to browse the separate read-only screens.

## Scope

Migration `20261215050000_company_editions` binds each subscriber company to its supported edition. The local installer separately binds only the development company to BD. The API accepts `ERP_COMPANY_EDITION=BD` only with this local database and issuer. It returns a verified BD/BDT/Dhaka profile on the scoped permissions response. `Verify` checks the binding, a spoofed edition header, a rejected empty write, report reads and empty books. See the [local edition rehearsal](../../../docs/architecture/multi-country-workflow-rehearsal.md).

- `apps/web/bangladesh` contains the Next.js site, with the existing server-side Supabase session library and shared ERP contracts. `Dhaka Travel Desk` is a local development company with a Dhaka HQ branch. Reports use BDT and Asia/Dhaka.
- Both editions import the workspace, navigation and screens from `apps/web/src`. Edit common UI there. The Bangladesh build selects its locale and display settings through `shared/edition.ts` and routes requests through the local adapter. No Malaysian API route or server page is mounted.
- **UI walkthrough** is the default for the four separate review and treasury accounts. The full workspace uses separate identifiers and test-only choices for branch, agent, route, source, cash and bank. No document or directory saves reach the database in this view. Sample sales are in Settings → Client walkthrough. Settings → Tax & VAT opens eight temporary worksheets. No filing or tax approval is available.
- **Company records** in the top bar opens the development company's data. Check for **BD test company**. The private development API uses `ERP_BD_LOCAL_WORKSPACE=1` for the shared operations listed in [ADR-049](../../../docs/architecture/decisions/ADR-049-local-workspace-parity.md). Staff permissions and authenticator checks still apply. Payroll can post approved test accruals and settlements in the isolated BDT ledger under [ADR-047](../../../docs/architecture/decisions/ADR-047-local-bangladesh-payroll-test-company.md). The website blocks direct `/api/*` requests in both views.
- Each switch checks the session, prompts for unsaved changes when applicable and reloads with a separate query cache. Invitations in company records use local capture. The test installation does not send invitation or password-reset email.
- The existing NestJS API runs in an isolated development instance. Only the Next.js server sends authenticated requests to the private API through the loopback TLS gateway. The gateway requires a private relay key and the API enforces live authorization. Local Auth and the ERP database use separate databases in the same development PostgreSQL container. Persistent data lives in the `seri-bd-development` Docker volumes. Encrypted credentials and local CA material are under the installing user's LocalAppData, outside the repository.
- `my.smaccounting.com` and `bd.smaccounting.com` are planned names. Hosted Bangladesh posting and statutory configuration are outside this local test. Use only synthetic employee and payroll data.

## Local password testing

The test installer can bind the empty Dhaka development company to the existing **Settings → Account and sign-in → Authenticator mode** policy. With **Off**, each staff member uses their own password, including reviewers and treasury. Existing authenticator enrolments are preserved. Permissions, independent approvals and the read-only walkthrough remain in force. Only the installation administrator can change this setting. Returning to **On** restores the verification requirement. See [ADR-052](../../../docs/architecture/decisions/ADR-052-local-password-test.md).

To keep both installed books empty, use the disposable transaction rehearsal from the repository root after building contracts and the API. Run `corepack pnpm exec node tests/browser/password-rehearsal.mjs`. This creates fresh PostgreSQL fixtures for MYR and BDT. The instructions below describe manual testing on a disposable installation. Saving or posting in **Company records** affects the selected company's data.

## Service vouchers on 4868

1. Sign in as `bd-admin` and check for **BD test company**. Go to **Settings → Voucher Management** or **Invoices → Create voucher type**. Select the service, choose the income treatment and map the accounts. Choose a primary reviewer and a different backup. The new service appears under **Invoices**. The walkthrough remains read-only.
2. For a gross-sale example use **1261** for receivables, **4261** for income, **5261** for service cost, **2261** for supplier payable and **2262** for tax if applicable. **1121** and **1122** are the service cash and bank accounts. These are empty test accounts, with no opening entries or prescribed tax rates.
3. Enter a current Dhaka date on **New invoice** and submit for approval. Sign in separately as the assigned reviewer and choose **Company records → Approvals**. Review the ledger effect before approving. Approval posts the transaction. The other reviewer is the backup after 24 hours. Each payment, credit and recovery needs its own approval. A pending transaction that crosses midnight may require rejection and re-entry with a permitted date.
4. Check **Reports → Service Sales & Balances**, **Accounting → Posted journals** and **Accounting → General Ledger**. A submitter cannot review their own work. Both dedicated voucher reviewers remain unable to backdate. The expanded administrator has the same backdating permission as the Malaysian test administrator, subject to period locks, reasons and approval requirements.

Use **Copy Voucher Reviewer 1 Password.cmd** for `bd-voucher-reviewer-1` and **Copy Voucher Reviewer 2 Password.cmd** for `bd-voucher-reviewer-2`. The scripts use the installing Windows user's encrypted local profile. No passwords are in the repository.

## Payroll test

1. Sign in as `bd-admin`, check for **BD test company**, then open **Payroll → Payroll Settings**. Select the test expense, liability and bank accounts. Add a statutory group with your test inputs, set the effective date on or before the start of the completed month you want to test and save it as a draft.
2. Sign in as `bd-payroll-reviewer` in a separate browser session. Open the same company and approve the test settings. As `bd-admin`, add an employee under **Employees**, then prepare and submit a run under **Payroll Runs**.
3. Review and approve the run as `bd-payroll-reviewer`. The run shows the posted accrual journal. Use `bd-payroll-treasury` to record synthetic settlement evidence and check the settlement journals.

On the installing Windows profile, **Copy Bangladesh Password.cmd** copies the `bd-admin` password. Run the following commands from this directory to copy each additional account's password to your clipboard:

```powershell
powershell.exe -NoProfile -Sta -File .\Start.ps1 -Action Password -StaffUsername bd-payroll-reviewer
powershell.exe -NoProfile -Sta -File .\Start.ps1 -Action Password -StaffUsername bd-payroll-treasury
```

## Windows operations

Run the PowerShell script in this directory in a fresh process. **Open Bangladesh.cmd** starts an installed workspace. The stack requires Docker Desktop, the repository's Node and pnpm versions, installed workspace dependencies, matching built API and contract packages and the locally staged `seri-qa-api:access-20261214` image.

| Action | Purpose |
| --- | --- |
| `Start.ps1 Install` | Initialize only the local BD stack, deploy the shared migrations, provision the scoped account once and verify the role on repeat runs. |
| `Start.ps1 AdminSetup` | Match the local MY administrator on the installed Dhaka development company as described in [ADR-050](../../../docs/architecture/decisions/ADR-050-local-bd-administrator.md). Run after initial installation. Never run against a rehearsal or hosted environment. |
| `Start.ps1 PostingSetup` | Explicitly install the [local test posting configuration](../../../docs/architecture/decisions/ADR-051-local-bd-test-posting.md) after AdminSetup. This creates reference accounts and a synthetic source and supplier only on the empty development company. It is separate from startup. |
| `Start.ps1 Build` | Build just the BD website. Stop its web process before rebuilding. |
| `Start.ps1 Start` | Run the local stack and website on 4868. |
| `Start.ps1 PasswordTestSetup` | Initialise Off once for the empty, isolated Dhaka company after AdminSetup and the ADR-052 migration. An existing policy is never overwritten. |
| `Start.ps1 Verify` | Check API readiness, identity, payroll configuration, scope rejection, reports and non-payroll journal counts. |
| `Start.ps1 VoucherSetup` | Provision voucher access in an existing BD installation with the voucher migration, preserving existing passwords and payroll roles. |
| `Start.ps1 CheckVouchers` | Sign in to the empty BD company as the maker and both reviewers. Check the builder, inboxes and ledger without saving or enrolling factors. |
| `Start.ps1 TestVouchers -VoucherRehearsal` | Run the posting browser test only against its dedicated Docker project, data volumes and credentials. Pause development first, use Install and Start with `-VoucherRehearsal`, then Pause that profile and Start development again. |
| `Start.ps1 Measure` | Run the verification checks and time 24 authenticated warm dashboard API reads in batches of four. |
| `Start.ps1 TestUI` | Run the matching browser tests on 4868 and check API isolation. Set `ERP_BD_PAYROLL_TEST=1` for the focused walkthrough and installed payroll forms test. |
| `Start.ps1 Test` | Legacy directory-backed frontend regression suite, retained for the earlier build. |
| `Start.ps1 StopWeb` | Stop only the recorded BD website listener. |
| `Start.ps1 Pause` | Stop this profile's web and Docker services and retain its volumes. |

Run scripts with `powershell.exe -NoProfile -File .\Start.ps1 <action>`. The development and test profiles use the same loopback ports and must run one at a time. Use TestUI for the isolated frontend. No Malaysian or Super Admin service is included.
