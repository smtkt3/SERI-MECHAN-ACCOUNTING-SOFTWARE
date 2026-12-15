# Malaysian subscriber installation

The customer site uses [Railway](https://subscriber-web-production-94ea9032.up.railway.app/sign-in). The web process is public. The NestJS process runs inside the same container on loopback. The container waits for API readiness, which requires the new Supabase database. It does not run migrations or a background worker. Deploy a single replica while the web session store is in memory. A restart signs users out.

The hosted operator and local test operator use separate Supabase projects, credentials and memberships. Only one console listens on port 4867 at a time. The management UI stays on loopback. The password-only test profile cannot administer hosted subscribers.

## Operator steps on the installation computer

From this folder use PowerShell 7. Close any unsaved console edits before switching.

- `pwsh -File ./Console.ps1 -Action Check` shows the current profile.
- `pwsh -File ./Console.ps1 -Action Hosted` checks the subscriber website and relay before switching port 4867.
- `pwsh -File ./Console.ps1 -Action ShowPassword` shows the separate hosted operator password only in an interactive terminal on the installing Windows account.
- Open [Super Admin](http://127.0.0.1:4867), sign in as `super-admin`, and enroll a private authenticator on first use. Use the hosted profile for customers.
- `pwsh -File ./Console.ps1 -Action Local` restores the local console. Local records and links stay on this computer.

Review plan pricing before onboarding. The three starter templates begin at zero. Configure the [sender records](Sender-DNS.md) before enabling invitations. With no sending key, the hosted service blocks creation and invitations before writing. Local rehearsals never send.

## Activation and recovery

Use **Businesses → Create business**. Check the owner email. After the business and identity link commit, the API submits the username, one-time setup link and permanent sign-in link to Resend. The recipient chooses their own password. The operator never sees a hosted activation secret.

A provider acceptance means that the provider accepted the request. Confirm delivery in Resend. On an uncertain result check the business list and provider status first. Issue a replacement invitation for an unactivated administrator from the existing business if needed. Never recreate the business to retry an invitation. An activated administrator needs a separate password recovery workflow.

## Deployment boundaries

Use only project `seri-mechan-subscribers` and service `subscriber-web`. The isolated Supabase reference is pinned in the bootstrap scripts. Use the session pooler at port 5432 and the Supabase CA. Apply repository migrations separately with the migrator role. Preserve the encrypted operator, profile encryption key and role passwords under the installing Windows account. Keep the console scripts and those credentials off the public server. The Railway runtime needs its own restricted database URL, Auth URL, publishable and server keys, CA, application encryption key, site origin and sender. Never deploy a local test profile. Keep the school and HQ projects independent.
