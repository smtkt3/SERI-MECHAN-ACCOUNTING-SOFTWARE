# Phase 2D — country release verification

22 December 2026 · Bangladesh first, then Malaysia · Windows development and Cloudflare staging

## Result

The 42 financial cases passed in disposable local companies. Both installed workspaces passed the browser checks. The two staging portals and Super Admin passed the signed-out boundary checks. This was an end-to-end rehearsal with synthetic data. It did not authorise a production launch or test transactions against the public sites.

| Workflow          |        BD |        MY | What was checked                                                                               |
| ----------------- | --------: | --------: | ---------------------------------------------------------------------------------------------- |
| Settlement        |       9/9 |       9/9 | Split collections, refunds, ticket changes, voucher totals, cheque flows, dashboard, drafts    |
| Allocation        |       2/2 |       2/2 | Concurrent payments, rollback, idempotent replay and historical balances                       |
| Corrections       |       4/4 |       4/4 | Stale amounts, competing corrections, statement reconciliation and internal transfer exclusion |
| New Receipt       |       2/2 |       2/2 | Direct posting, automatic cash, bank and split payment journals                                |
| Owner posting     |       1/1 |       1/1 | No second operator for owner-managed sales, collections and four voucher types                 |
| Approval workflow |       1/1 |       1/1 | Configurations that still require approval                                                     |
| Services          |       1/1 |       1/1 | Custom service vouchers and settlements against journals                                       |
| Payroll           |       1/1 |       1/1 | Country payroll and independent settlement against the ledger                                  |
| **Total**         | **21/21** | **21/21** | Each suite owns a separate PostgreSQL fixture. Never add financial amounts across fixtures.    |

The [Phase 2A scenarios](phase-2a-transaction-reconciliation.md) were rerun for BDT and then MYR. Each group used `node tests/browser/password-rehearsal.mjs <currency> <group>` in a fresh process. Detailed assertions cover the listed reports and workflows. An open page check does not prove every possible filter, export or accounting policy.

## Installed workspaces and staging

- Each installed workspace opened 80 distinct sidebar targets using its local test administrator. Both passed the language, currency, dashboard width checks from 360 to 1440 pixels, New Receipt Submit visibility and sign-out checks. Returning directly to the protected receipt path required sign-in. No financial data was entered through the installed browsers.
- On the first run the new check targeted the Receipt Voucher path. The corrected test opens the sale editor at `/ticketing/new-sale`. Both complete reruns passed without page errors or HTTP errors from the workspace origin.
- Reproduce using `node tests/browser/workspace-editions.mjs BD --release-check` and then MY. Supply the BD local test credential through the existing private environment. The test avoids changes to saved views, theme and favorites.
- Internal liveness and readiness each returned HTTP 200 on both local and both staging APIs. The prepared MY browser port serves the UI. Check the API inside that container for health.
- `VerifyAccess.ps1` passed 11 public signed-out checks. Cloudflare Access challenged the admin routes, the country logins opened directly, signed-out workspace requests redirected and the operator routes denied access. `Verify.ps1` also passed internal gateway, isolated network, cookie and rate-limit checks. These probes did not sign in as the live Google owner.
- All 24 Super Admin unit checks and two PostgreSQL subscriber baseline checks passed. The latter exercised operator separation and agency limits on the repository's dedicated subscriber fixture.

## Mail and identity

The disposable identity service passed invitation, activation, sign-in, password replacement, one-time recovery, alias resolution and cross-site denial checks. The restricted mail test checked allowed recipients, signatures, expiry, invitations, delivery events and revocation. The PostgreSQL mail test covered 127 messages across MY, BD and Super Admin, including restart, pagination, search, duplicate prevention, delayed callbacks and encrypted archive integrity. Notification fixtures exercised Calendar, billing and subscription scheduling in both time zones, including recipient restrictions. No real messages were sent.

## Phase 2C follow-up and safety

- The [earlier sustained load tests](phase-2c-dashboard-recovery.md) covered 2,288 validated reads. This follow-up installed the PostgreSQL branch lookup change on the four test installations. It did not repeat the throughput benchmark.
- Before upgrading, the seven databases were backed up, restored into isolated targets and checked. Candidate migrations were rehearsed there first. Development moved from 111 to 114 completed migrations and staging from 113 to 114. The prior MY development checksum for `20261215070000_refund_dashboard_link` matched after line-ending normalisation. The original migration history was preserved.
- The daily Windows task is set for 02:15 Malaysia time on this machine. Its first manual invocation through Task Scheduler returned zero. All seven post-upgrade databases across four installations restored from those captures with the portable file. The checks compared ordinary table row counts and contents, owners, grants and row-security flags. At the end of testing, the installed company counts, journal and line counts and journal content fingerprints matched the pre-upgrade measurements.
- A fresh replay of each previously downloaded dummy archive used its own key from the portable kit. BD took 29.925 seconds and MY took 21.965 seconds. Each replay verified 123 tables, 21 private objects and 14 controls. Each country passed both the key validation case and the independent restore case. These times exclude download and key retrieval.
- Root TypeScript, targeted ESLint, formatting, browser script syntax and Git whitespace checks passed. GitHub Actions targets pushes to main and develop or pull requests into those branches. These results are from local runs.

## Operating limits

Follow the [recovery guide](country-recovery.md). The owner must move the private kit to protected offline storage. The scheduled backups remain on this PC. Only the earlier encrypted dummy archives were stored off-site. A second physical machine, unattended execution after a reboot, end-to-end provider delivery and production-scale concurrency remain outside this run. No production rollout, DNS change, new off-site transfer or Railway command was performed.
