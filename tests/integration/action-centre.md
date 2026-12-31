# Action Centre local rehearsal

The two editions share the Action Centre at `/exceptions` and owner controls at `/settings/action-centre`. The original permission codes, document paths and case history still apply. Open **More options** for the full register, export, coverage and recovery tools.

## Reading the queue

- **Needs Action** shows active work. **Needs attention** includes all open cases, including snoozed work and pending review. **Urgent** is the critical subset. The cards overlap, so do not add them together.
- Grouping happens after access and search filters, before pagination. A group opens its individual cases. Only cases with distinct source identifiers, known amounts, the same currency and active evidence get a combined amount. Amounts across different issues may refer to the same document.
- Use **Check sources** and continue if a scan has another batch. No records with incomplete checks does not prove an empty queue. Opening a linked record and returning can request a new check when the original access and verification are still valid.
- Automatic assignment only runs on an authorised scan with assignment rights. It targets unassigned open work and checks the proposed staff member’s source access. Escalation sets a minimum priority. Review and verified closure remain separate steps.
- Daily owner mail starts disabled. It uses the company day, the owner’s registered address and the verified shared Accounts mailbox. The local worker captures the message on loopback. Delivery is claimed once per company day. A failed or uncertain capture does not trigger another automatic send.
- Seri AI can classify a question on the local model using a restricted vocabulary. The verified, permission-filtered summary supplies all figures and links. The assistant uses local rules when inference is unavailable, slow or disagrees with a recognised intent. It cannot post, approve or close cases.

## Repeatable checks

1. Run the web tests with `node node_modules/vitest/vitest.mjs run --config apps/web/vitest.config.mts --maxWorkers 1`. Type-check the mail worker with `node node_modules/typescript/bin/tsc --noEmit -p apps/worker/mail/tsconfig.json`.
2. Use disposable restores of the two synthetic editions with networking disabled, PostgreSQL listening only on a Unix socket, and the Action Centre migration installed. The rehearsal expects a company owner, another active member, working trade mappings and the local mail role.
3. Run `tests/integration/action-centre.sql` through `psql -XqAt -v ON_ERROR_STOP=1 -v c=<company-uuid>` on each isolated restore. It rolls back the test policy, synthetic issues, verification and daily claims. To run the mailbox check, also set `-v action_mail_fixture=1` and pipe only the final JSON line to `node tests/integration/action-mail.mjs MY` or `BD` in memory. Keep this output out of logs.
4. For the browser rehearsal use the existing local test login fixtures, a private screenshot output directory in `PAY_QA` and the local test password in `BD_PREVIEW_PASSWORD`. Run `node tests/browser/action-centre.mjs`. The test reads settings without saving them and intercepts the synthetic queue in the browser.
5. Compare local journal counts, total debits, total credits and sorted row fingerprints for the accounting, finance, travel and business schemas with the preflight snapshot.
