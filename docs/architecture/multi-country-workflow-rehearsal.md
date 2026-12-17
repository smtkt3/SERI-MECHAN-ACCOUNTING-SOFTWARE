# Malaysia and Bangladesh local rehearsal

Reviewed 15 December 2026 under [ADR-043](decisions/ADR-043-local-edition-rehearsal.md). This extends the [foundation review](multi-country-foundation-review.md). It covers isolated tests and the local Dhaka company. It does not authorise customer activation or live posting.

## Where to look

| Address                                       | Behaviour                                                                                                                                                                     |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Malaysia HQ](https://127.0.0.1:4866/sign-in) | Existing installation. Verified the HTTPS sign-in page and redirect. No business data was read or written.                                                                    |
| [Super Admin](http://127.0.0.1:4867/)         | Existing console. Verified the entry page only. The live-connected profile still provisions Malaysia only. The MY/BD selector is restricted to the separate test profile.     |
| [Bangladesh](http://localhost:4868/)          | The default walkthrough uses test fixtures. Choose **Company records** for the local Dhaka database. Choose **UI walkthrough** to return. Both views block financial posting. |

## Stage 4. Subscriber operations

The disposable installer requires an unused rehearsal database and a dedicated synthetic operator with multifactor verification. Only that profile offers both editions. The tests checked the rendered business form, both country calendars at midnight, company creation, owner grants, duplicate invitation protection, suspension, reactivation, read-only expiry and renewal. Subscription pricing stays in MYR. Company accounting follows the chosen edition.

The signed API test exercised the subscription path through NestJS and PostgreSQL with a simulated invitation provider. A separate disposable Supabase Auth test generated an invitation per country and exercised the actual activation handler, rejected replay and verified the original password and account after sign-in. It sent no email. These checks do not exercise a single hosted customer session from invitation email to dashboard.

## Stage 5. Dhaka company

The records view uses the authenticated company binding, BDT and Asia/Dhaka. It separates the login generation, company IDs and query cache from the walkthrough. The original six permissions remain. The server validates allowed paths and requires a verified authenticator for directory saves. Posting, refund execution and external feeds remain unavailable in the records view.

Playwright verified both views, the 65 walkthrough navigation links, dashboard dialogs, receipt register, seven directory screens, voucher split, refund entry, comparisons, VAT worksheets, client demo and logout. Signed API tests in a disposable company created and edited carriers and sectors and rejected password-only writes, incorrect scope, missing records mode and document creation. The installed Bangladesh development database contained zero ticket documents, journals, catalog records and counterparties after testing.

## Stage 6. Central ledger

The two independent PostgreSQL runs used the same synthetic policy and identical amounts in MYR and BDT. No conversion or statutory tax calculation was applied. Ticket Summary counted two tickets under the expected airline, agent and issuing employee. Sales were 200.00, split collections were 120.00 cash and 30.00 bank.

| Ticket             | Gross refund | Penalty        | Agency fee | Applied against due | Paid back | Supplier recovery |
| ------------------ | -----------: | -------------- | ---------: | ------------------: | --------: | ----------------: |
| Partially refunded |        80.00 | 10.00 customer |       5.00 |               50.00 |     15.00 |             45.00 |
| Fully refunded     |       100.00 | 15.00 agency   |       5.00 |                0.00 |     95.00 |             55.00 |

Each run reconciled six journals with 770.00 on each side and closing debits and credits of 80.00. Cash plus bank was 40.00, customer dues were zero and supplier payables were 40.00. Self-approval failed and a repeated posting request did not duplicate a journal.

The dashboard previously missed posted refund journals in its evidence query. [The migration](../../packages/database/prisma/migrations/20261215070000_refund_dashboard_link/migration.sql) adds links only for the matching company, journal, refund and accounting date. A separate unmatched journal triggered the expected discrepancy. No posted data was rewritten. This migration has been tested on disposable databases only.

## Stage 7. Local checks and limits

- A PostgreSQL custom-format dump restored transactionally into a second database in the same disposable cluster. Both company bindings, grants and access boundaries survived. The temporary operator was denied on the restored database. This check used existing cluster roles and empty books.
- On the empty local Dhaka database, 24 warm authenticated dashboard reads in batches of four took 135 ms at the median, 849 ms at the 95th percentile and 898 ms at maximum. This measures the loopback API including TLS and decoding. Browser startup, large books and hosted capacity require separate measurements.
- Before hosted testing, use isolated staging credentials, exercise delivered mail and recovery links, validate the worker across restart, restore onto a fresh cluster with representative ledger data and rehearse rollback. Test the complete subscriber session and country isolation through the intended private API. Review Bangladesh policies and effective-dated tax rules separately before any posting release. Keep real HQ data out of rehearsals.

## Repeating the local checks

Use the repository toolchain and Docker Desktop. Run from the repository root with built API and contract packages. Keep hosted connection settings out of the shell. The temporary Auth harness requires cached container images and a free loopback port 54897. It creates and removes its own project. The SQL installer in that directory belongs only to the disposable fixture.

```powershell
corepack pnpm exec vitest run apps/web/super-admin/tests/editions.test.ts apps/api/tests/subscriber-email.test.ts apps/api/tests/edition-rehearsal.test.ts
powershell.exe -NoProfile -File infrastructure/deployment/edition-rehearsal/Test-Identity.ps1
corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/edition-rehearsal --maxWorkers=1
powershell.exe -NoProfile -File infrastructure/deployment/bangladesh/Start.ps1 TestUI
powershell.exe -NoProfile -File infrastructure/deployment/bangladesh/Start.ps1 Measure
```

Run the currency test in a fresh shell with no other financial test flags. The test uses a separate database for each invocation.

```powershell
try {
  foreach ($currency in @('MYR', 'BDT')) {
    $env:ERP_TEST_CURRENCY_REHEARSAL = $currency
    corepack pnpm exec vitest run --config vitest.integration.config.mts tests/integration/phase08-ticketing.integration.test.ts -t 'reconciles synthetic settlement currency parity'
    if ($LASTEXITCODE -ne 0) { throw "Ledger check failed for $currency" }
  }
} finally {
  Remove-Item Env:ERP_TEST_CURRENCY_REHEARSAL -ErrorAction SilentlyContinue
}
```
