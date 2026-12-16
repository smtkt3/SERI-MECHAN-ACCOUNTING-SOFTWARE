# Malaysian subscriber installation

## Super Admin operations

Use **Businesses → Create business** and select Malaysia. Bangladesh is visible for planning and cannot provision an accounting company. Verify the owner's sign-in address, branch, plan, prices, dates and limits before committing. Contact and billing addresses are separate from the sign-in identity.

- **Usage & storage** shows active memberships, branches and measured BSP file bytes. Pending uploads reserve space. A blank file quota means no subscription cap. The 80% warning includes reservations. Open the business to see the approximate size of selected rows. This figure excludes other tables, indexes, backups and shared database overhead.
- **Security** lets a verified operator request recovery for the linked owner. Record a reason. Supabase sends a password link to the matched confirmed address. Keep passwords out of the console. Operator acceptance does not prove inbox delivery. **Require fresh sign-in** blocks previous logins on company requests for the whole business.
- To change sign-in email, open the business and select **Change sign-in email**. The owner opens **Subscriber notices** in their signed-in company, verifies their current password and follows the email confirmations. Then use **Verify and sync email** on the same business. Cancelling a proposal cannot recall provider mail. If the owner has lost the old mailbox, escalate for an ownership review.
- **Support** lists internal tickets, resolutions and announcements. Open a business to record a ticket or publish a message. Subscribers can read their company's announcements in **Subscriber notices**. Never include credentials or financial details.
- **Reports** exports monthly new-business and recorded collection totals in MYR. Renewal value assumes unchanged prices. These are subscription metrics and do not create accounting journals.

Run `node apps/web/super-admin/tests/desktop-mail.cjs` and `node apps/web/super-admin/tests/operations.cjs` from the repository root for synthetic browser checks. They intercept management requests and never send mail. The PostgreSQL verification script uses the isolated local rehearsal database on 54876 and rolls back its test transaction. Never point it at the live database.

## Active setup on this computer

Super Admin and the Malaysian accounting site run locally. The database, sign-in and invitation emails use the separate live Supabase project `seri-mechan-subscribers`. The public subscriber preview is offline. Existing HQ and rehearsal data remain separate. The desktop profile never starts a local database or imports rehearsal records.

1. Start Docker Desktop. In PowerShell 7 in this folder run `./Local.ps1 -Action Start`. After first setup, the existing **Open Super Admin.cmd** and **Open Subscriber Accounting.cmd** shortcuts use the desktop profile.
2. Open [Super Admin](http://127.0.0.1:4867) and check for **Local app · Live Supabase**. Use `super-admin` and the live password available through **Show Super Admin Password.cmd** on the installing Windows account. Enrol an authenticator on first sign-in. Password-only testing stays isolated.
3. Check **Plans & pricing** before creating a real business. Use **Businesses → Create business**. The owner's email is the sign-in name. Creation saves real data even when the invitation fails. Edit a declined address before linking. A linked sign-in address cannot be reassigned through profile editing.
4. [Supabase's default sender](https://supabase.com/docs/guides/auth/auth-smtp) only supports existing project team addresses and allows two emails per hour. Do not give customers project access for mail delivery. The free sender uses Supabase's standard template. Open the invitation on this computer to set a password, then use [Business sign-in](http://127.0.0.1:54877/sign-in). External onboarding needs a public application address and an appropriate email sender.
5. Check the inbox before reissuing a pending invitation. Acceptance is separate from inbox delivery. If the address is already registered, verify who owns the account. A business does not need to be recreated to retry.

Run `./Local.ps1 -Action Check` to check the local profile and database readiness. Run `./Local.ps1 -Action Stop` to stop both apps and keep desktop selection for the next launch. A restart signs users out. To rebuild, stop the apps and from the repository root run `docker build -f infrastructure/deployment/subscribers/Dockerfile -t seri-subscriber-local:20261215 .` and `pwsh -File infrastructure/deployment/local-platform/Start.ps1 -Action Build`. This setup expects the installed DPAPI credentials, the project-specific CA and the invite-only callback in `local-mail.toml`. No database migration or worker is launched by the web container.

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
