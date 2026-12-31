# Malaysian subscriber installation

## Client workspaces

In the desktop console, open **Businesses → business profile → Client workspace**. A verified platform operator edits a seven-day configuration sandbox, runs each enabled synthetic example and requests review. The developer download contains the proposed settings and example responses. Keep confidential content out of labels and support reasons. An authenticated owner opens **Subscriber notices → Client workspace** on the subscriber site to review a proposal. Each edit resets approval. After approval, the operator activates the release. Immediate suspension switches off the selected feature and cancels the pending release.

Support requires a separate reason and scope. A pending request expires after 24 hours. Owner consent grants the requesting operator read-only diagnostic summaries for 15, 30 or 60 minutes. Either party can revoke early. No operator sign-in as the client, journal access, booking changes or payment initiation is part of these controls. History shows the last 50 events.

### Register an adapter

Use the business ID under **APIs → Connection setup**. On the installer computer run `./Set-ClientConnector.ps1 -Business <uuid> -Kind booking -Endpoint https://adapter.example.org/booking` with the approved public adapter URL. Enter a read-only token only in the private prompt. The other kind is `payment`. The installer protects the registry with Windows DPAPI and loads it into the private API on subscriber service start. Only trusted deployment administrators should control endpoints and the Docker engine. To remove access immediately, suspend the feature in the console and revoke the adapter token. Remove its registration with `./Set-ClientConnector.ps1 -Business <uuid> -Kind booking -Disconnect` before restarting. Recheck the connection after a credential or endpoint change.

Each adapter accepts HTTPS GET with bearer authentication, a five-second timeout and no redirects. Return JSON `{"ok":true}` for `?health=1`. For `?reference=DEMO-B01`, return exactly `{"kind":"booking","reference":"DEMO-B01","status":"confirmed"}`. Booking statuses are pending, confirmed or cancelled. Payment statuses are pending, settled or declined. Use an opaque reference and keep it out of provider logs. Each vendor needs an adapter matching this contract. An enabled API requires successful testing before release.

### Scope and rollout

Use only the subscriber project pinned in Local.ps1. Confirm its activation, migration history, subscriber operator controls and capacity functions first. Use the approved subscriber migration process to apply only `20270101010000_client_workspaces` after the isolated rehearsal. Do not apply unrelated pending ERP migrations. Verify RLS, function grants and unchanged subscriber and accounting data. The desktop installer continues using its original image until the verified digest from `docker --context desktop-linux image inspect seri-subscriber-local:client-workspace-20270101 --format '{{.Id}}'` is recorded in `client-workspace.image` in the installer's private Subscriber CLI directory. Switch through Local.ps1 only after database verification. Check readiness, operator and owner sessions, and the two protected endpoints. For rollback, stop the upgraded profile, move the marker aside and start the previous profile. Retain the append-only history.

The isolated PostgreSQL suite is `tests/integration/client-workspace.integration.test.ts`. From the repository root run `node apps/web/super-admin/tests/operations.cjs --workspace` against the desktop console and `node apps/web/super-admin/tests/client-owner.cjs` for the owner screen. These browser tests intercept business traffic and use synthetic fixtures.

For the signed API rehearsal, set `ERP_TEST_SUBSCRIBER_IMAGE` to the verified local subscriber image ID and run `pnpm exec vitest run --config vitest.integration.config.mts tests/integration/client-workspace.integration.test.ts`. This runs a separate copy of the installed API against the test container, using disposable signing keys, synthetic identities and simulated adapter responses. Without that image ID the suite runs the database flow alone. The standalone accounting API in the current checkout depends on later branch migrations and is incompatible with this pinned subscriber baseline.

## Super Admin operations

Use **Businesses → Create business** and select Malaysia. Bangladesh is visible for planning and cannot provision an accounting company. Verify the owner's sign-in address, branch, plan, prices, dates and limits before committing. Contact and billing addresses are separate from the sign-in identity.

- **Usage & storage → Manage capacity** changes the selected agency’s limits immediately after you enter a reason and save. The price, dates and plan defaults stay the same. File limits use decimal GB, stored to the nearest MiB. A blank limit removes the subscription cap. Limits must cover active memberships, active branches, stored BSP files and reserved transfers. The separate record estimate excludes other tables, indexes, backups and shared database overhead.
- **Pause uploads** stops new BSP transfers. Existing reservations can finish and existing evidence stays readable. **Pause staff access** blocks everyone except the linked owner on the next scoped request. Clear a checkbox and save to resume. Use **Staff access** for a specific member. Individual holds survive agency-wide pauses, and paused members keep their seats. Ordinary subscription and membership restrictions still apply.
- **Capacity alerts** shows agencies at or above 80% of any limit, including pending uploads. **Agencies with pauses** finds current holds. These are in-app indicators refreshed when you open or refresh the page. **Change history** shows the agency’s subscription and access changes in Malaysia time, including the operator, reason and capacity comparisons for new controls.
- **Security** lets a verified operator request recovery for the linked owner. Record a reason. Supabase sends a password link to the matched confirmed address. Keep passwords out of the console. Operator acceptance does not prove inbox delivery. **Require fresh sign-in** blocks previous logins on company requests for the whole business.
- To change sign-in email, open the business and select **Change sign-in email**. The owner opens **Subscriber notices** in their signed-in company, verifies their current password and follows the email confirmations. Then use **Verify and sync email** on the same business. Cancelling a proposal cannot recall provider mail. If the owner has lost the old mailbox, escalate for an ownership review.
- **Support** lists internal tickets, resolutions and announcements. Open a business to record a ticket or publish a message. Subscribers can read their company's announcements in **Subscriber notices**. Never include credentials or financial details.
- **Reports** exports monthly new-business and recorded collection totals in MYR. Renewal value assumes unchanged prices. These are subscription metrics and do not create accounting journals.

Run `node apps/web/super-admin/tests/desktop-mail.cjs` and `node apps/web/super-admin/tests/operations.cjs` from the repository root for synthetic browser checks. They intercept management requests and never send mail. The PostgreSQL verification script uses the isolated local rehearsal database on 54876 and rolls back its test transaction. Never point it at the live database.

## Settings on port 4867

### Local operator controls

- **Admin team** lets the verified owner invite a new dedicated address. Use a separate email from any subscriber account. The recipient opens the Supabase setup link on this computer, sets a password, then opens http://127.0.0.1:4867 and replaces `super-admin` with the invited email. Enroll an authenticator. Provider acceptance alone cannot confirm delivery. A role change or pause signs out delegated sessions on this console. Only the owner can change team access.
- **Administrator** can suspend, resume or renew subscriptions. **Billing manager** can review balances, record payments and renew. **Support executive** opens and resolves tickets. **Technical administrator** checks health and records external job results. **Auditor** reads balances, backup evidence and recent activity. These roles grant no accounting company membership.
- **Sign-in & security** lists your console sessions and recent activity since restart. End another local session, change your own password or verify a replacement authenticator before removing the old one. These updates require fresh MFA. Keep your current device until verification succeeds. A password change supersedes the installation password you may have saved locally. The default idle limit is 30 minutes since your last authenticated console request. The absolute session lifetime is eight hours. The sidebar Security page still manages subscriber recovery.
- **Domains** saves separate proposed hostnames for the admin, Malaysian and Bangladeshi apps. It cannot change DNS, certificates, callback addresses, routing or the private API.
- **System health** checks console uptime, the authenticated API, its database transaction and Auth. The local worker checks the subscriber sign-in page and publishes its heartbeat every 30 seconds. A missing signal or a heartbeat at least 90 seconds old requires attention. Accounting queues remain on standby. The last 30 changes cover this monitoring run. Errors and uptime cover this console process.
- **Backups** displays the listed Supabase database backups and point-in-time recovery status separately from operator reports. An empty list provides no evidence of a completed backup. Review independent copies before drawing conclusions. A listed date is the provider’s insertion timestamp. Confirm retention separately. Record a unique reference, completion time, outcome and retention date for independent backup jobs and restore drills. Never enter a backup URL, credential or customer data. Defaults are 24 hours between backups, seven days of retention and 90 days between restore drills. These targets do not schedule backups, change retention or run restores.
- **Notifications** opens health and backup alerts for the verified owner. Open the relevant alert to investigate. Visible monitoring panels recheck every minute except during evidence entry. Passive checks do not extend the console session. **Export status** saves a JSON report with timings, targets when available, changes, alerts and checks. It excludes account names, business records, credentials and operator notes.

### Desktop monitoring setup and recovery

Build `@erp/contracts` and `@erp/worker` with Corepack pnpm before launching the console. On Windows, use `./Install-Monitor.ps1 -CliPath <path-to-supabase.exe>` with the pinned 2.110.0 Windows x64 executable. The installer verifies its SHA-256 and keeps a private copy outside the repo. The worker verifies the digest again before each read. Use the dedicated Seri Mechan CLI profile in the Subscriber CLI directory. The worker runs only the fixed project’s [list backups](https://supabase.com/docs/reference/api/v1-list-all-backups) command every 30 minutes and retries a failed check in five minutes. An invalid CLI, profile, response or login shows unavailable. Refresh checks reads the latest worker result without starting another provider request.

The desktop launcher starts the independent monitor without database or mail configuration. Only the launch identifier and a bounded, validated snapshot are shared through the installing user's local profile. A restart invalidates the old snapshot. If the heartbeat stops, check the worker build and restart the desktop console using `Console.ps1 -Action StopDesktop` followed by `Console.ps1 -Action Desktop`. This ends current console sessions. If only the provider check fails, verify the dedicated CLI login and installed executable. Monitoring runs while this console and computer are running. It does not provide off-site uptime monitoring or send notifications outside the app.

For a scoped desktop build, compile contracts and API, run `Build-Relay.ps1` then `Build-Capacity.ps1` from this directory in a clean workspace. The relay build uses a temporary `apps/web/.operator-relay-turbo` directory. Only the subscription relay and its compiled dependencies are added to the pinned image alongside the scoped API changes. Install reviewed migrations separately.

### Agency defaults

- **General** sets the signed-in console name, resized logo and browser icon, company identity, support details and activity time zone. Dates in the contract and financial reports stay on the edition calendar.
- **Subscriptions** sets the starting cycle, trial selection, trial duration, renewal warning window and paid grace period. The initial grace period is zero. Only a new paid subscription or renewal takes the current grace period. After it expires, access becomes read-only. Discretionary suspensions and individual holds still take precedence. Changing settings leaves existing terms, prices and limits intact.
- **Notifications** configures the bell and Usage & storage thresholds. Open the bell to load current counts. The alert window is independent of the fixed 30-day sales forecast. There is no scheduled email job.
- **Email & delivery** controls the automatic invitation after creation and operator-initiated recovery. Manual invitations remain available on the business. Check provider verifies the operator binding without sending mail. Supabase manages the secure email templates and sender. Copy the editable follow-up messages from a business profile. The delivery log distinguishes provider acceptance, decline and uncertain results. Check the mailbox before retrying an uncertain request.
- **Payments & billing** selects allowed methods for recording collections, bank details and instructions. Payments → View statement displays the current agreement under the configured prefix, business code and term start date. Print or save the statement as a PDF. It does not issue a tax invoice, charge an account or post a journal.
- A verified platform administrator saves a revision with a reason. A stale version is rejected. **Change history** lets you draft a restore from the latest five versions or original defaults. Review all sections before saving. Activity contains action summaries. Credentials and activation proofs have no settings fields.

## Active setup on this computer

Super Admin and the Malaysian accounting site run locally. The database, sign-in and invitation emails use the separate live Supabase project `seri-mechan-subscribers`. The public subscriber preview is offline. Existing HQ and rehearsal data remain separate. The desktop profile never starts a local database or imports rehearsal records.

1. Start Docker Desktop. In PowerShell 7 in this folder run `./Local.ps1 -Action Start`. After first setup, the existing **Open Super Admin.cmd** and **Open Subscriber Accounting.cmd** shortcuts use the desktop profile.
2. Open [Super Admin](http://127.0.0.1:4867) and check for **Local app · Live Supabase**. Use `super-admin` and the live password available through **Show Super Admin Password.cmd** on the installing Windows account. Enrol an authenticator on first sign-in. Password-only testing stays isolated.
3. Check **Plans & pricing** before creating a real business. Use **Businesses → Create business**. The owner's email is the sign-in name. Creation saves real data even when the invitation fails. Edit a declined address before linking. A linked sign-in address cannot be reassigned through profile editing.
4. [Supabase's default sender](https://supabase.com/docs/guides/auth/auth-smtp) only supports existing project team addresses and allows two emails per hour. Do not give customers project access for mail delivery. The free sender uses Supabase's standard template. Open the invitation on this computer to set a password, then use [Business sign-in](http://127.0.0.1:54877/sign-in). External onboarding needs a public application address and an appropriate email sender.
5. Check the inbox before reissuing a pending invitation. Acceptance is separate from inbox delivery. If the address is already registered, verify who owns the account. A business does not need to be recreated to retry.

Run `./Local.ps1 -Action Check` to check the local profile and database readiness. Run `./Local.ps1 -Action Stop` to stop both apps and keep desktop selection for the next launch. A restart signs users out. For the December 16 desktop release, the subscriber installation contains 91 migrations through `20261216010000_subscriber_capacity_controls` and `20261216020000_subscriber_settings`. The company-edition and refund report migrations are separate pending changes. Rebuild this local API from the existing December 15 image after running `corepack pnpm --filter @erp/contracts build` and `corepack pnpm --filter @erp/api build` at the root, then `pwsh -File infrastructure/deployment/subscribers/Build-Capacity.ps1`. Use `pwsh -File infrastructure/deployment/local-platform/Start.ps1 -Action Build` for the console. This setup expects the installed DPAPI credentials, the project-specific CA and the invite-only callback in `local-mail.toml`. No database migration or worker is launched by the web container.

## Deferred Railway and Resend profile

The following instructions only apply after separately restoring the public service, updating the Auth redirects and configuring a verified sender. Do not switch the console while the desktop profile is running. The NestJS process runs inside the same container on loopback. Deploy a single replica while the web session store is in memory.

The hosted operator and local test operator use separate Supabase projects, credentials and memberships. Only one console listens on port 4867 at a time. The management UI stays on loopback. The password-only test profile cannot administer hosted subscribers.

### Hosted operator steps on the installation computer

From this folder use PowerShell 7. Close any unsaved console edits before switching.

- `pwsh -File ./Console.ps1 -Action Check` shows the current profile.
- `pwsh -File ./Console.ps1 -Action Hosted` checks the subscriber website and relay before switching port 4867.
- **Show Super Admin Password.cmd** opens a masked window on the installing Windows account. Select **Copy password** or **Show password**. Switching to another window hides the password again.
- Open [Super Admin](http://127.0.0.1:4867), sign in as `super-admin`, and enroll a private authenticator on first use. Use the hosted profile for customers.
- `pwsh -File ./Console.ps1 -Action Local` restores the local console. Local records and links stay on this computer.

Review plan pricing before onboarding. The three starter templates begin at zero. Configure the [sender records](Sender-DNS.md) before enabling invitations. With no sending key, the hosted service blocks creation and invitations before writing. Local rehearsals never send.

### Hosted activation and recovery

Use **Businesses → Create business**. Check the owner email. After the business and identity link commit, the API submits the username, one-time setup link and permanent sign-in link to Resend. The recipient chooses their own password. The operator never sees a hosted activation secret.

A provider acceptance means that the provider accepted the request. Confirm delivery in Resend. On an uncertain result check the business list and provider status first. Issue a replacement invitation for an unactivated administrator from the existing business if needed. Never recreate the business to retry an invitation. An activated administrator needs a separate password recovery workflow.

## Deployment boundaries

Use only project `seri-mechan-subscribers` and service `subscriber-web`. The isolated Supabase reference is pinned in the bootstrap scripts. Use the session pooler at port 5432 and the Supabase CA. Apply repository migrations separately with the migrator role. Preserve the encrypted operator, profile encryption key and role passwords under the installing Windows account. Keep the console scripts and those credentials off the public server. The Railway runtime needs its own restricted database URL, Auth URL, publishable and server keys, CA, application encryption key, site origin and sender. Never deploy a local test profile. Keep the school and HQ projects independent.
