# Private MY and BD images

Follow [ADR-073](../../../docs/architecture/decisions/ADR-073-private-native-staging.md). Build from a clean checkout of the approved release with BuildKit. Use the repository root as the context. Run these two independent builds on the release builder.

```sh
docker build --platform linux/amd64 -f infrastructure/deployment/cloudflare-containers/Country.Dockerfile --build-arg APP_EDITION=MY -t seri-my-private:review .
docker build --platform linux/amd64 -f infrastructure/deployment/cloudflare-containers/Country.Dockerfile --build-arg APP_EDITION=BD -t seri-bd-private:review .
```

Both images contain the shared API and the standalone Next app. The BD build sets `ERP_PRIVATE_STAGING=BD` for the web build only. An existing reviewed API and web image can also be wrapped using the adjacent `Dockerfile` with `APP_IMAGE` pinned by digest and the corresponding `APP_EDITION`. The build checks the compiled edition and session support. The launcher checks the installed edition against the runtime profile before opening a listener.

| Build and runtime `NATIVE_SITE` | Only accepted site              | Additional binding                                                    |
| ------------------------------- | ------------------------------- | --------------------------------------------------------------------- |
| MY                              | https://my-private.seritrip.com | Verified MY installation                                              |
| BD                              | https://bd-private.seritrip.com | Enrolled staging `ERP_PRIVATE_TENANT_ID` and `ERP_PRIVATE_COMPANY_ID` |

Assign each site its own staging project, TLS Redis store, keys, Access application and immutable image digest. Supply secrets to the Worker at runtime. Keep database credentials, keys and CA material out of the image context and build arguments. Each image exposes only the web app on port 3000 after the loopback API on 3001 reports ready. The launcher never migrates or seeds a database.

Run `pnpm exec vitest run infrastructure/deployment/cloudflare-containers/tests/start-country.test.mjs` for offline checks. Before enabling a route, rehearse Access and application authentication, scope denials, session recovery, readiness and synthetic ledger transactions as specified in ADR-073.
