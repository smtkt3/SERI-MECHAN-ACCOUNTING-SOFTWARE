# Bangladesh accounting · local walkthrough and company records

Open [Bangladesh accounting](http://localhost:4868) with username `bd-admin`. On the same Windows account that installed it, run **Copy Bangladesh Password.cmd** and paste the generated password. The site shows the existing Malaysian workspace in its Bangladesh palette. **BD UI test · posting off** identifies this build. Use test values only.

## Scope

Migration `20261215050000_company_editions` binds each subscriber company to its supported edition. The local installer separately binds only the development company to BD. The API accepts `ERP_COMPANY_EDITION=BD` only with this local database and issuer. It returns a verified BD/BDT/Dhaka profile on the scoped permissions response. `Verify` checks the binding, a spoofed edition header, a rejected empty write, report reads and empty books. See the [local edition rehearsal](../../../docs/architecture/multi-country-workflow-rehearsal.md).

- `apps/web/bangladesh` contains the Next.js site, with the existing server-side Supabase session library and shared ERP contracts. `Dhaka Travel Desk` is a local development company with a Dhaka HQ branch. Reports use BDT and Asia/Dhaka.
- The Bangladesh App Router imports the original workspace, navigation and screens from `apps/web/src`. Change those shared components for common UI fixes. The webpack configuration under `apps/web/bangladesh` applies country-specific display changes and resolves the shared client to a local fixture adapter. No Malaysian API route or server page is mounted.
- **UI walkthrough** is the default. The full workspace uses separate identifiers and test-only choices for branch, agent, route, source, cash and bank. No document or directory saves reach the database in this view. Sample sales are in Settings → Client walkthrough. Settings → Tax & VAT opens eight temporary worksheets. No filing or tax approval is available.
- **Company records** in the top bar opens the development company's data. Check for **BD records · posting off**. The dashboard, reports, receipt register and Master Entry use the local private API under the user's six existing permissions. Directory edits require an authenticator and persist in the development database. Use synthetic records only. The server requires the isolated API flag `ERP_BD_RECORDS=1`, the exact company and a supported operation. It rejects direct financial writes. The website blocks all `/api/*` requests in both views.
- **UI walkthrough** in the top bar switches back. Each switch checks the session, prompts for unsaved changes when applicable and reloads with a separate query cache. A fresh login starts in the walkthrough. The local records view omits disconnected integrations and platform settings.
- The existing NestJS API runs in an isolated development instance. Only the Next.js server sends authenticated requests to the private API through the loopback TLS gateway. The gateway requires a private relay key and the API enforces live authorization. Local Auth and the ERP database use separate databases in the same development PostgreSQL container. Persistent data lives in the `seri-bd-development` Docker volumes. Encrypted credentials and local CA material are under the installing user's LocalAppData, outside the repository.
- `my.smaccounting.com` and `bd.smaccounting.com` are planned names. No domain routing, hosted subscriber onboarding, fiscal policy, Bangladesh tax configuration or financial posting has been activated. Do not use the development company for customer data. See ADR-041 and ADR-042.

## Windows operations

Run the PowerShell script in this directory in a fresh process. **Open Bangladesh.cmd** starts an installed workspace. The stack requires Docker Desktop, the repository's Node and pnpm versions, installed workspace dependencies, matching built API and contract packages and the locally staged `seri-qa-api:access-20261214` image.

| Action | Purpose |
| --- | --- |
| `Start.ps1 Install` | Initialize only the local BD stack, deploy the shared migrations, provision the scoped account once and verify the role on repeat runs. |
| `Start.ps1 Build` | Build just the BD website. Stop its web process before rebuilding. |
| `Start.ps1 Start` | Run the local stack and website on 4868. |
| `Start.ps1 Verify` | Check API readiness, identity, scope rejection, reports and empty ticket and journal counts. |
| `Start.ps1 Measure` | Run the verification checks and time 24 authenticated warm dashboard API reads in batches of four. |
| `Start.ps1 TestUI` | Run the matching browser tests on 4868, check the API isolation and confirm the development books are empty. |
| `Start.ps1 Test` | Legacy directory-backed frontend regression suite, retained for the earlier build. |
| `Start.ps1 StopWeb` | Stop only the recorded BD website listener. |
| `Start.ps1 Pause` | Stop this profile's web and Docker services and retain its volumes. |

Run scripts with `powershell.exe -NoProfile -File .\Start.ps1 <action>`. The development and test profiles use the same loopback ports and must run one at a time. Use TestUI for the isolated frontend. No Malaysian or Super Admin service is included.
