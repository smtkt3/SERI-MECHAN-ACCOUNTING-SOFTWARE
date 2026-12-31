# Private native hosting

[ADR-073](../../../docs/architecture/decisions/ADR-073-private-native-staging.md) covers this profile. The historical MY-only Wrangler template is a separate offline fixture. Use `native-config.mjs` with the current images.

| Target | Private hostname           | Scope                                                                                                          |
| ------ | -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| MY     | my-private.seritrip.com    | Isolated MY subscriber project with subscription checks and encrypted TLS Redis sessions                       |
| ADMIN  | admin-private.seritrip.com | Same test project, dedicated operator identity with MFA, restart-invalidated sessions and no external delivery |
| BD     | bd-private.seritrip.com    | Separate staging project, tenant and company pinned, BDT and Asia/Dhaka, encrypted TLS Redis sessions          |

## Prepare a release

1. Archive the verified Git revision into an empty build context. Never include the local profile, provider secrets, dumps or ignored files. Follow [country image builds](COUNTRY.md) for MY and BD. For ADMIN build using `docker build --platform linux/amd64 -f infrastructure/deployment/cloudflare-containers/operator/Dockerfile -t seritrip-admin-private:<revision> .` at the root.
2. Verify each image before pushing to the account registry. Use the matching repository name `seritrip-<lowercase-kind>-private` and pin the returned SHA-256 manifest digest. A local image ID is insufficient.
3. In an isolated release directory use cf 1.4.0, Vite 8.4.6 and @cloudflare/vite-plugin 2.2.3 with the repository's jose version. Use the Cloudflare Vite plugin. Copy worker.mjs, gateway.ts, profile.mjs, operator/profile.mjs and native-config.mjs preserving paths. Write the output of `renderPrivateConfig({ kind, account, project, myProject, issuer, audience, digest })` to cloudflare.config.ts. For BD also pass tenant and company UUIDs. Use the distinct Access audience for this hostname and the signed-in organization's issuer. All inputs are non-secret deployment metadata. Never deploy a sample digest.
4. Run `cf deploy --dry-run` with the staging profile. Check account, exact image, script and Access target. The generated Worker has no public routes, previews or workers.dev address. Deploy privately with protected runtime secrets supplied via the provider. ADMIN needs the staging publishable key, runtime URL, trusted root and master entry key listed in the [original profile](README.md). MY and BD additionally need separate Redis endpoint credentials and independent 32-byte session keys. Never give the runtime the installation password, service role, migration credentials or local capture flags.
5. Require an existing owner-only Access application on the exact hostname before connecting a domain. Check unauthenticated denial, signed-in MFA, session isolation, restart, subscription cutoffs, synthetic posting and ledger agreement. Exercise operator permissions independently. External invitations, password recovery mail, live settlement and background queues remain outside the operator pilot. Keep unverified sites unrouted. Roll back using the last verified image and matching configuration. Leave database history intact.

## Deferred Bangladesh activation

Keep BD offline until a separate project exists. Create and verify the isolated project, install the restricted roles and controlled migrations, provision an authorized synthetic BD company and enrolled staff, and check active BD binding, currency, time zone and scope. Verify the app refuses the MY project, missing BD identifiers and cross-company reads. Recheck the owner policy and test sessions before assigning the hostname. Neither the live subscriber database nor an existing paused project is a staging substitute.
