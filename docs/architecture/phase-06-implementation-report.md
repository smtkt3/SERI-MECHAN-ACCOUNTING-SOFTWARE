# Phase 06 local implementation and verification

**29 November 2026, Asia/Kuala_Lumpur**

Phase 06 delivers manual and reversal journal workflows, an independent approval issuer, posted journal enquiry, the account ledger, and the company trial balance. It uses the existing central engine for all posting. The reviewed Phase 05A release was `7661ad214d69187c7f5869e530c80b50a25083df`. The starting HEAD and Phase 05B documentation checkpoint was `8145d4f653862cbc77bdf0dc7d062b60256f33d6`. The working tree was clean at the start.

## Workflow and financial safety

Manual and reversal drafts retain immutable revisions, server-generated review snapshots and action history. Submission freezes the selected revision. PostgreSQL re-resolves the locked effects before granting the exact approval. The receipt binds the preparer, independent approver, nominated executor, request and effect digests, and expiry. The engine enforces withdrawal, current access, backdating permissions and expiry for unused receipts. Legally scoped direct accounts are accepted. Subledger-controlled adjustments remain blocked until a supported subledger contract exists. A full reversal uses the original effects and can commit only once.

Posting persists the journal, numbering, lines, financial audit, outbox, first-use changes, transactional company ledger version and workflow linkage in one transaction. An unresolved intent blocks revisions and cancellation. Authorised reconciliation returns a committed receipt or a lock-confirmed absence. Company-scoped DATE reports apply exact base-currency arithmetic to committed entries. Keyset pagination retains running balance history and rejects stale ledger versions, including after backdated posting. [Architecture, state machine, lock order and formulas](./phase-06-journal-workflow-and-ledger.md) · [API and permissions](../accounting/phase-06-journal-api.md)

## Verification

The controlled populated upgrade retained legacy journals, reversal links, lines, receipts, numbering, financial configuration and audit/outbox digests. Legacy committed replay continued to return the same journal, and a new Phase 05-format command posted through the upgraded engine. The Phase 05 failure rehearsal still checks the 12-migration boundary, exact intermediate state and verified rollback. The repository Prisma schema now includes Phase 06. Parity is checked after applying Migration 13 to the populated baseline and during fresh replay. The five new tables enforce company RLS and deny direct runtime writes. The restricted runtime can request receipt issuance only through the controlled approval workflow. Its PostgreSQL gateway validates the checker, nominated executor and frozen review before issuing the receipt.

Local API tests signed synthetic ES256 JWTs against a loopback JWKS server and used real restricted PostgreSQL roles. They exercised AAL1 and AAL2, self-approval denial across multiple role assignments, cross-scope denials, stale version and effect races, and posting before and after approval withdrawal. A workflow-link fault rolled back the journal, numbering and downstream evidence. A simulated lost commit response recovered the original result and an interrupted rollback remained unresolved until locked reconciliation. Independent expected results verified historical FX inversion, running balances across pages, totals across financial years, inactive and closed-period history, and exact sums larger than a stored line.

| Gate                                                                                | Result                                                                                                                    |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`, `pnpm prisma:validate`, `pnpm build`              | Passed. The build completed all nine workspace tasks.                                                                     |
| `pnpm typecheck:root`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`           | Passed. ESLint used a 4 GiB local Node heap.                                                                              |
| `pnpm test`                                                                         | 84 unit tests and 9 architecture tests passed.                                                                            |
| `pnpm test:integration --maxWorkers=2 --disableConsoleIntercept --reporter=verbose` | 106 integration tests passed, including all 12 new Phase 06 cases. Release total 199 tests, zero failures and zero skips. |
| `pnpm audit --prod` and `pnpm audit --audit-level=high`                             | Passed. The production audit reported zero known advisories. Two moderate development-only advisories remain.             |

The first complete concurrent run crossed Prisma's 15-second transaction deadline on one trial-balance request while the Docker image builds were active. On the same disposable ledger, the initial aggregate's plan rescanned a scoped index 3,754 times, used 76,898 shared-buffer hits and took 5,647 ms. The materialized comparison took 149 ms with 266 hits. The final query uses that scoped materialisation and produces totals and requested rows from one aggregate. The end-to-end historical FX and pagination case passed in 2,857 ms after the change. The release retains the existing timeouts and makes no production capacity claim.

Production API image `travel-erp-phase06-api:local` (`sha256:5be4807baeb783bfa29347a9fec601854154a7715d65521cfaea41d5febfe02d`) contained the accounting engine and all 13 expected migration hashes. In the isolated production smoke, liveness and PostgreSQL readiness both returned HTTP 200. Production worker image `travel-erp-phase06-worker:local` (`sha256:bda3e2c910538bac5aabe24d053e263fe6177b30cf02bfee6c9961deccffb574`) completed standby smoke without starting a relay. Both images ran as non-root and excluded development tools.

## Migration and checkpoint

| Order | Directory                                       | SHA-256                                                            |
| ----- | ----------------------------------------------- | ------------------------------------------------------------------ |
| 13    | `20261129060000_phase06_manual_workflow_ledger` | `54c2ebda40dc6cc5df403dfc2a001b4587ab28ab1e3d41913836f60e36f30f80` |

Migrations 01–12 match the reviewed release byte-for-byte. Migration 13 adds the company workflow and evidence tables, the transactional ledger version, and the nominated executor field. Phase 06A subsequently verified a fresh 12-migration restore and deployed the same Migration 13. The original local verification checkpoint is `66e4bacf64fae2d6fd30808c48a7a0c0f02a906a`. [Hosted migration plan](../database/phase-06-hosted-migration-plan.md) · [Phase 06A deployment report](./phase-06a-hosted-deployment-report.md)

## Readiness verdicts

| Area                              | Verdict                                                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Manual journal lifecycle          | Locally verified for drafts, immutable revisions, explicit approval states and action history.              |
| Independent approval and issuance | Locally verified with exact review binding, independent maker-checker and current executor selection.       |
| Posting, revocation and recovery  | Locally verified for atomic linkage, stale receipts, one committed result and authoritative reconciliation. |
| Full reversals                    | Locally verified for concurrent attempts, immutable originals and exact historical effect inversion.        |
| Ledger and trial balance          | Locally verified for exact amounts, earlier opening balances and stale pagination.                          |
| Scope, permissions and MFA        | Locally verified through signed synthetic JWTs, scoped workflows and restricted PostgreSQL roles.           |
| Migration and artifacts           | Fresh and populated replay, SQL checks, Prisma parity and refreshed container verification passed locally.  |
| Hosted deployment                 | Verified later in [Phase 06A](./phase-06a-hosted-deployment-report.md).                                     |
| Actual company accounting         | Pending genuine configuration and professional approval. All ACC-01–ACC-11 decisions remain open.           |

Recurring journals, legacy opening-balance imports, automated close, accruals and FX revaluation, service principals, travel subledgers, statutory presentation, frontend and outbox delivery are deferred.
