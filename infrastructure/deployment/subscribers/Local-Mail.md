# Local Mail Centre

This rehearsal runs in the Malaysia workspace on 4866 and Bangladesh Company records on 4868. Use the left sidebar to open **Mail Centre → Overview**. The Bangladesh walkthrough stays read-only. Select **All branches** with company-wide reporting access. Branch-only and section-limited accounts cannot open company mail. Accounting, payroll and master data permissions still apply.

## Try it

1. Open **Settings → Email Management**. Add a personal sender or an administrator-managed shared sender. Use a sample address such as `accounts@example.test`. Set the department, signature and preferred sender. Shared senders are limited to their owner and named staff with access.
2. Click **Test email**. Open **Mail Centre → Test mailbox** to inspect the captured message. All four options are simulations in this installation. Gmail and Microsoft go through local consent and token fixtures. Verified domain uses a local verification response. Custom SMTP uses an authenticated loopback receiver. No DNS updates, remote sign-in or external delivery occur. Do not type real secrets.
3. Choose **Compose email** or use **Email** on a supported report. Select the recipient, reporting dates and document. Preview the content, then save a draft, schedule or send. A test recipient at `bounce.test` simulates a bounce, and `fail.test` simulates a failure. Open **Failed & bounced** for details. A message marked Review requires checking before attempting a new send.
4. **Mail contacts** stores a separate address for correspondence. An authorised staff member can use the Master Entry address on a statement without updating the original record. **Bulk statements** queues separate messages for selected debtors. The worker rechecks outstanding balances. It skips repeated same-day bulk sends for the same contact and document type.
5. **Templates** supports `{{company}}`, `{{name}}`, `{{balance}}` and `{{date}}`. In Email Management administrators can choose reminder days relative to the due date, local time, a final escalation address, settlement acknowledgements and a daily sending limit. Save an Accounts shared default and contact addresses first. Automation starts disabled. Settlement means a previously observed open item has cleared. It does not establish which payment method cleared it.
6. Schedule a management report for today, the previous seven completed days, or the previous full month. Monthly schedules start on the first. The next schedule is calculated for Dhaka or Kuala Lumpur. Review pending sends under **Scheduled**.

## Operations

The worker uses encrypted envelopes in `integration.mail_spool` with a separate key per installation. The browser cannot provide the authenticated identity or the database connection. The restricted relay can enqueue and poll its response. The worker can operate the spool and request scoped read-only reports. A worker rechecks sender grants and document permissions before submission. It does not write journal entries, approvals or party master records. Captured attachments are report summaries generated from the local books. No live mail tracking or external address validation is enabled.

On these provisioned workstations the following command starts missing local workers and leaves running ones alone.

```powershell
pwsh -File ./infrastructure/deployment/subscribers/Start-LocalMail.ps1
```

Keep the existing restricted Mail-26-Keys directory and its DPAPI backups outside the checkout. Restoring the database alone cannot recover the encrypted messages. A replacement Malaysia web container also needs its matching relay file mounted read-only at `/run/secrets/erp-mail.json`. Never rerun initial provisioning to replace missing keys. On a clean, separately approved local installation apply the controlled migration first, then provision each portal once with Enable-LocalMail.ps1. No automatic API migration or external mail fallback is used.

For a local operator summary run `node apps/worker/mail/usage.mts`. The output contains edition totals for companies, senders, monthly captured messages, messages awaiting attention, pending messages and total captured bytes. It does not publish mailbox contents or change the separate Super Admin site. Use `--folders` with the browser rehearsal to check the ten sidebar pages and mobile drawer without sending more test messages.

## Checks

Run the focused worker suite with `pnpm --filter @erp/worker exec vitest run tests/business-mail.test.ts` on a workstation with Playwright Chromium installed. The browser rehearsal in `tests/browser/mail-local.mjs` is restricted to the two loopback origins. Its default run writes synthetic senders and messages to the test mailboxes. Use `--bd` for Bangladesh with the local preview credential supplied privately, or `--view` for a navigation check.

External mail needs a separately configured provider, an authenticated token and credential lifecycle, sender verification, provider bounce handling and a deployment review. Neither a captured message nor a simulated verification proves live delivery.
