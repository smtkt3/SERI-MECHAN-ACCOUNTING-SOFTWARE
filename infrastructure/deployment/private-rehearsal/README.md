# Private SeriTrip rehearsal

See [ADR-054](../../../docs/architecture/decisions/ADR-054-private-country-rehearsal.md). Use synthetic data only. No real payments, customer imports or production databases. The only permitted external delivery is the [approved one-inbox staging mail](ACCOUNT-MAIL.md). No automatic deployment. The PC and Docker must stay running for the websites to respond. The installed workspaces use separate services and volumes.

| Host                    | Private service           | Initial state                                                |
| ----------------------- | ------------------------- | ------------------------------------------------------------ |
| my-staging.seritrip.com | MY subscriber application | Empty. The operator creates the first synthetic MY business. |
| bd-staging.seritrip.com | BD workspace              | Independent Dhaka test company, user `bd-admin`              |
| admin.seritrip.com      | Operator console          | User `super-admin`, manages the test MY service only         |

## Run and check on Windows

From this folder use PowerShell 7, Docker Desktop for Linux containers, Git, the approved Node and pnpm versions and a prepared repository checkout. The image build uses an archive of the pinned release. Keep the local archive private and unmodified. Run `pwsh -File ./Build.ps1` to build. For a **new** installation only, run `pwsh -File ./Staging.ps1 -Country my -Action Prepare` and repeat with `bd`. Preparation uses temporary loopback ports 58276/58277 and 58286/58287. Never use an existing volume or restore real data into these projects.

After a reboot or pause, use the existing installation.

```powershell
pwsh -File ./Staging.ps1 -Country my -Action Start
pwsh -File ./Staging.ps1 -Country bd -Action Start
pwsh -File ./Verify.ps1
```

The checks use private PostgreSQL, API readiness, an ephemeral signed-token fixture, each portal and its assets, and the signed-out console response. They make no claim about live Access. Credentials are generated separately for each installation and protected with Windows DPAPI under the installing user’s local application data. Never share Docker inspection dumps, rendered Compose configuration, token files, or setup QR codes. To sign in on a trusted PC, use `pwsh -File ./Staging.ps1 -Country my -Action CopyPassword` for the operator or `bd` for the BD admin. Paste only into the corresponding private login. Clear the clipboard afterward. Finish the normal authenticator setup yourself.

## Resume the approved staging tunnel

The staging containers do not auto-start after a reboot. After Docker Desktop starts, run the three existing installation commands above from this folder. Once both APIs and the private gateway tests pass, run the following in PowerShell 7 on the same PC. This uses the dedicated connector only. No private settings are printed.

```powershell
$privateEnv = Join-Path $env:LOCALAPPDATA 'Seri Mechan Accounting\Seritrip Private\e61b04f\connector\edge.env'
$edge = @('compose', '--env-file', $privateEnv, '-f', './edge.yaml', '--profile', 'connect')
pwsh -NoProfile -File ./VerifyAccess.ps1 -BeforeConnect
if ($LASTEXITCODE) { throw 'Check the Access policy, DNS and certificates before reconnecting.' }
docker @edge up -d --wait gate tunnel
if ($LASTEXITCODE) { throw 'Check the private gateway and Docker connector.' }
pwsh -NoProfile -File ./VerifyAccess.ps1
if ($LASTEXITCODE) {
  docker @edge stop tunnel
  throw 'The Access check failed after startup. Verify the connector stopped.'
}
```

Check **seritrip-private-staging** in Cloudflare Tunnels for **Healthy** and exactly three published applications. The connector uses HTTP/2 because QUIC timed out on the test network. Only the country sign-in pages and required web routes can be reached without an Access identity. A Google login at the operator host does not grant an ERP role or replace application MFA. Open the Super Admin site first to provision a synthetic MY subscriber. BD has a separate login. The verified Resend domain is reserved for later use. Keep real application delivery disabled here.

## Before any route is published

1. Verify the mail forwarding inventory, destinations, SPF, website and redirect records with the owner. Resolve any dependencies on the old DNS provider before moving nameservers. Wait for an active zone and valid edge certificates.
2. Start with three separate self-hosted Access applications protecting the exact hosts above with the approved owner email. No wildcard. Confirm owner authentication works, keep short sessions and disable caching. Never change the shared owner policy to open the country sites.
3. Use a dedicated named connector for this rehearsal. Keep its token file outside this repository, readable only by the owner and Docker. Provide `OWNER_EMAIL`, `AUD_MY`, `AUD_BD`, `AUD_ADMIN` and the absolute `PRIVATE_TUNNEL_FILE` path via a private environment file. Use each app’s distinct audience. The issuer must match the Cloudflare One team in gateway.mjs.
4. Only after confirming Access protection, configure the exact hosts to reach the gateway at `http://127.0.0.1:8080` within the shared connector container network namespace, leaving the host header intact. No private network routes, host-machine proxy, API routes or alternate origins. Unmatched requests must fail. The connector is disabled by default. Use `docker compose --env-file $privateEnv -f edge.yaml --profile connect up -d --wait` only for the approved online test.
5. With all three hosts still restricted, check `pwsh -File ./VerifyAccess.ps1 -OwnerOnly`. For direct sign-in, put `COUNTRY_LOGIN=application` in the private connector environment file. If absent, the gateway requires Access for all three. Run `Verify.ps1` and recreate only the gate and tunnel services with the edge command above. Inspect both sign-in forms and signed-out workspace redirects inside the connector before changing Access.
6. Apply a separate country-only Access policy with action Bypass and selector Everyone **only** to the entire exact `my-staging.seritrip.com` and `bd-staging.seritrip.com` Access applications. Keep the existing owner policy available for rollback. The local gateway permits only defined web paths, checks origin on writes, and limits sign-in requests per host and connecting IP. The applications still verify sessions, permissions, MFA and company scope. Never apply the country policy to the operator, a wildcard or another application.
7. Run `pwsh -File ./VerifyAccess.ps1`. This checks both forms, workspace redirects, signed-out API boundaries and operator challenges without credentials. Check sign-in, sign-out and role isolation with synthetic users. Never use a real business for these checks.

## Owner-only operator login

Keep the existing owner challenge active while preparing Google. Use the [Cloudflare Google setup](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/) with a dedicated web OAuth client. The JavaScript origin is `https://gentle-recipe-d528.cloudflareaccess.com` and the sole redirect is `https://gentle-recipe-d528.cloudflareaccess.com/cdn-cgi/access/callback`. Keep the client secret in provider settings only. Restrict test users to the existing approved owner. Test the returned email before selecting Google as the only provider on the admin application and enabling instant authentication. Preserve the same audience, owner policy and application MFA. Verify in a separate browser session with no Access cookie. A Google account prompt can still appear.

## Rollback

Restore the original owner-only policy on both country applications first, then set `COUNTRY_LOGIN=access` in the private connector file and recreate the gate and tunnel. Use `VerifyAccess.ps1 -OwnerOnly` for the fully private state. For an operator login issue, restore the previous sign-in providers with instant authentication off, retaining the exact owner policy and signed-token checks. If any sensitive path becomes public, stop the tunnel immediately.

## Stop safely

Stop the connector first with `docker compose --env-file $privateEnv -f edge.yaml --profile connect stop tunnel gate` if it was started. Confirm access has been withdrawn. Run `pwsh -File ./Staging.ps1 -Country my -Action Pause` and repeat with `bd`. These steps retain the private volumes. Do not run volume pruning, database resets or cleanup against any installed service.

## Updating an installed test environment

Use a verified 40-character Git commit with Build.ps1 -Revision. Check all four image tags before running Staging.ps1 -Action Upgrade -Country my -Revision and the BD equivalent with the same commit. Upgrade uses only local images. The application version is saved independently of the original installation and its data volumes. To roll back, repeat Upgrade using the prior application commit or e61b04f for the original installation. Run both Verify.ps1 and VerifyAccess.ps1 after each rollout. Keep the console restricted to the authorized owner. All invitations on the test installation must stay offline.
