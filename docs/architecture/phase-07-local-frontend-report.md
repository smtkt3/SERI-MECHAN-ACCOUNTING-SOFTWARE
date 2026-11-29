# Phase 07 local accounting workspace

**29 November 2026, Asia/Kuala_Lumpur**

The Phase 06 runtime baseline was `66e4bacf64fae2d6fd30808c48a7a0c0f02a906a`. The later Phase 06A evidence checkpoint was `fe2ab9752f412f17057f8f520bb0c1047c04e4b9`, which was also the clean starting HEAD. The historical hosted development evidence records 13 applied migrations, 42 application tables and 38 forced-RLS tables. The Phase 06A hosted user sessions could verify denials. Positive accounting workflow evidence came from local verification. [Phase 06A deployment report](./phase-06a-hosted-deployment-report.md)

## Architecture and screen contracts

The existing monorepo now contains a Next.js App Router web application and a shared `@erp/ui` package. Next.js uses the approved navy, blue and light accounting palette, Inter, tabular figures and IBM Plex Mono references. The journal editor uses React Hook Form and the shared Zod draft contract. TanStack Query owns server state. TanStack Table renders each bounded server page.

The same-origin BFF uses a per-request Supabase client and verifies the user's identity with Auth. An opaque HttpOnly cookie references the bounded server session. HTTPS sessions use a Secure host-prefixed cookie. Rotation and authenticator verification are serialized per session. Mutations require the configured exact Origin and action header. Same-origin routes forward an allowlisted operation, the verified bearer token and explicit tenant and company context to NestJS. Private responses use no-store. The browser keeps company route preferences and scoped unresolved operation identifiers. Journal contents and server caches stay in memory. Logout and identity changes clear protected caches, and company route changes create separate caches.

| Screen                           | Authoritative NestJS contract                                                                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Company shell                    | `GET /me`, `/me/companies`, `/me/permissions`, `/companies/:id`                                                                                                 |
| Workspace and readiness          | `GET /accounting/configuration/readiness` and scoped capability checks                                                                                          |
| Journals and approvals           | `GET /accounting/journal-workflows` with server-side submitted filtering for the approval list                                                                  |
| Editor and submitted review      | Existing create, revision, submit, review, scoped account and configuration reads                                                                               |
| Approval and cancellation        | Existing approve, reject, withdraw and cancel commands. `GET /accounting/journal-workflows/:id/approval-context` provides safe provenance and executor choices. |
| Posting and recovery             | Existing post and reconcile commands. Ambiguous responses require authoritative reconciliation or a committed result read.                                      |
| Posted journal and reversals     | `GET /accounting/ledger/journals/:id`, scoped workflow provenance and the existing full reversal workflow                                                       |
| General Ledger and trial balance | Existing account and trial-balance reports with server totals, keyset cursors and rejection of stale ledger versions                                            |

The editor saves drafts separately from submission and retains entered values after validation and version conflicts. Account pickers identify subledger-controlled accounts. Approval binds the displayed revision and review digest to the nominated executor. After MFA, the UI refreshes permissions and workflow context and requires a new confirmation. Amounts remain exact decimal strings. The editor labels any exact entry totals as a preview. The report displays server opening, movement, running and closing balances and retains accounting date fields without timezone conversion. Event time is formatted in company timezone.

The existing posting contract allows the independent checker to nominate the preparer or the checker. The local fixture has a third generally authorised poster to verify that an eligible role alone cannot post another actor's journal. Company-wide routes require company scope. Setup warnings are distinct from workflow validation and do not disable permitted activity.

## Local data contract additions

Migrations 01–13 match the runtime baseline byte-for-byte. The forward-only local migration `20261129070000_phase07_workflow_approval_projection` adds a single read gateway. It is needed because restricted runtime has no direct receipt-table read or private journal-eligibility helper grant. The gateway preserves those restrictions while returning company-scoped names, executor choices and expiry. It reuses the existing identity and eligibility functions, has a fixed search path and checks caller and company scope. It returns no receipt ID, external subject, hash or reusable capability. The journal list adds current narrative and accounting date, the approval list adds a submitted filter, and posted detail adds the linked reversal ID. Posting rules are those of Phase 06. [API contract](../accounting/phase-06-journal-api.md) · [Session and API transport ADR](./decisions/ADR-025-web-session-and-api-transport.md)

Migration 14 SHA-256 is `21617259d8ddb4eca6bf728f3ddb81fff9666301b6b70838a24cd869c58ea2e2`. Posted manual journal and reversal records link to their named workflow provenance. Legacy or other engine-source journal rows show their recorded posting actor and source, with named workflow approval fields available when linked.

## Demo and verification boundary

From the repository root, run `pnpm install --frozen-lockfile`, `pnpm build` and `pnpm --filter @erp/web demo`. The starter runs a local production Next.js server, a real NestJS runtime and a disposable PostgreSQL 17 instance with all migrations and separate database roles. A loopback service simulates only the Supabase Auth protocol and issues signed ES256 fixture sessions. Real local approval UI and the PostgreSQL issuer produce approval receipts. The expiry test ages an already-issued disposable receipt to exercise the elapsed window. Test-only controls are bound to loopback behind a per-run key. No signers, privileged test data or control endpoints ship in the application image. [Local demo and browser commands](../../apps/web/README.md)

## Test and visual evidence

`pnpm test` passed 84 unit and 9 architecture tests. `pnpm test:integration --maxWorkers=1 --disableConsoleIntercept --reporter=dot` passed 107 tests across nine files with zero skips. The Phase 06 199-test baseline and Phase 06A 42-test focused run are historical and overlap the current suite. The current Vitest inventory has 200 tests. The PostgreSQL suite exercises the additive approval projection in addition to the established financial gateway checks.

Frozen install, workspace and root type checks, lint, Prisma validation and the production build passed. The production dependency audit reported no known vulnerabilities.

All six Chromium Playwright tests passed against the production Next.js build. The tests use separate browser contexts and cover these scenarios.

1. Prepare and submit through the editor, independently approve after MFA, deny a poster whom the checker did not nominate, drop a real posting response and reconcile to one posted journal. Enquire on the posted journal and its exact General Ledger and trial balance figures.
2. Preserve entries through a conflicting revision and guard unsaved navigation. Hold an approval request across a real withdrawal and require a fresh review. Verify the stored historical FX rate in the review.
3. Enforce private routes, safe redirects, cookie and origin checks. Reject an unlisted proxy route, disregard an old report response on company change and clear the other tab on logout. Distinguish empty, setup-incomplete and unavailable views.
4. Keep four concurrent reads on the same authenticated browser session while the fixture rotates a short-lived Auth token.
5. Present an expired approval, revoke it through withdrawal, reapprove and post. Create and independently approve a full reversal, then navigate both original and reversal links.
6. Preserve running balances on later pages. Reject a cursor after backdated posting and reject a continuation after read access is revoked.

The main browser journey retains eight synthetic PNGs in its Playwright results under `apps/web/test-results`. The workspace, editor, independent review, posted journal, General Ledger and unresolved outcome were inspected at 1440 px. The trial balance was inspected at 1366 px and 390 px. The visual pass corrected editor columns and narrow monetary totals. Dense report tables scroll within their own regions. Checks covered keyboard focus, named controls, status announcements, representative rendered contrast of at least 4.5:1 and no document overflow or clipped totals at 390 px. The suite keeps video and tracing off.

## Production artifacts

| Local image                       | Image ID                                                                  | Runtime verification                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `travel-erp-phase07-web:local`    | `sha256:97d46dc58e2ed184cb8c69bb0206935fbcf49ca632d8e63f8236fbd43f83b0a5` | UID 100, sign-in HTTP 200, unauthenticated session HTTP 401. Fixture files, test tools and the database package are absent.      |
| `travel-erp-phase07-api:local`    | `sha256:1f510d87ce7fe09d88799af6115b6008e27238a4b0b691e0874375aeccfd8da8` | UID 100, 14 embedded migrations, exact Migration 13 and 14 checksums. Test tools and the tested secret paths are absent.         |
| `travel-erp-phase07-worker:local` | `sha256:a30810fbbc4c5b4bbe01dbf4b92252aa025920e44a5319cc5131581cd4765d80` | UID 100, seven queues registered and clean shutdown in production smoke mode. Test tools and the tested secret paths are absent. |

The API includes the additive workflow read projection and the new migration. The worker packages the updated shared contracts, which triggered its rebuild. The worker smoke used synthetic configuration and kept consumers in standby. All container probes ran with external networking disabled.

## Local release verdicts

| Area                               | Verdict                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Functional UI                      | Verified locally from company selection through journals, reports and readiness.                                     |
| Accounting workflow integration    | Verified against NestJS and disposable PostgreSQL with restricted credentials, including recovery and full reversal. |
| Authorisation and session handling | Verified locally with signed fixture identities, real NestJS guards, refresh rotation, MFA and scope changes.        |
| Financial display correctness      | Verified for the exercised large amounts, fractional values, historical FX and server-reported running balances.     |
| Browser acceptance                 | All six Chromium tests passed.                                                                                       |
| Accessibility and responsiveness   | Keyboard and responsive checks passed at the tested widths. A comprehensive assistive technology audit remains open. |
| Production build                   | Web, API and worker images built and passed their respective local runtime checks.                                   |
| Hosted verification                | Unexecuted for Phase 07.                                                                                             |

## Hosted verification boundary

A hosted rollout requires explicit deployment authority for Migration 14 and the app, hosted Auth and real authenticator verification, scoped production identities and HTTPS configuration. The current session store supports one Node process. Multiple instances require a shared server-side store and coordinated refresh. Actual company accounting remains gated on the open ACC-01–ACC-11 decisions.
