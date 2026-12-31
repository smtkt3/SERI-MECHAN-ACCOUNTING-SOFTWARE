# ADR-057 — Local report assistant and email trial

Approved by the owner for localhost on 22 December 2026. Applies only to the installed MY, BD and Super Admin trial profiles. No hosted rollout.

## Decision

Extend ADR-056 for a strictly local model trial and a limited outbound mail test. Keep the three applications on their current addresses. No cloud AI, paid services, changes to Cloudflare or financial writes. Run a small pinned local model through a loopback-only interface with remote features disabled. Permit downloads of the model and runtime from their upstream publishers. Limit resource use, concurrency, query length and runtime. Treat the output as an untrusted suggestion for a supported query. Do not execute model text, arbitrary SQL, tools or URLs. Require explicit action for any Calendar task.

Existing authenticated reports and the subscriber overview remain authoritative. Recheck user, company, branch, report and field permissions. Never join the country reports to the operator console. Ground totals, alerts and projections in exact decimal values, dated sources and drill-downs. Do not transmit private threads, identifiers, party details, salaries or financial figures to a model. Use short-lived conversation context and reset it on scope changes. Preserve the existing report assistant if inference is unavailable.

## Email boundary

Use the existing Resend sending-only identity with exactly one owner-approved test mailbox. Allow only labelled synthetic or aggregate test briefings for that mailbox. Keep its address in protected configuration outside Git. No customer or staff mail, attachments with records, invitations or mail to other destinations. No CC, BCC, arbitrary message body or client-supplied addresses. Verify the address at the last possible point. Do not copy or alter the hosted gateway configuration. Persist preferences and duplicate protection across local restarts. Use a local background worker with tightly scoped access, separate per-portal scheduling, bounded retries, delivery evidence and an off switch. Refuse unknown destinations, stale or unverified scopes and missing grants. A browser can be closed but the PC, workers and local services must be running. Site administration stays separate from subscriber books.

For unattended mail permit an isolated, protected local service with only the required summary capability for each explicitly enabled test profile. No console role gets direct access to the ledger. Prefer authenticated application reads or restricted database functions. Protect local configuration with Windows user protection. Do not put private keys, personal addresses or chat text in logs or the repository.

## Acceptance and rollback

Use disposable fixtures for writes. Verify control of recipients, email delivery evidence, attribution, branch changes, date boundaries, ambiguous questions, model failure, multilingual handling, no automated accounting actions, performance and restored database fingerprints. Preserve prior builds, credentials, backups and migration history. Disabling the local runner stops email and inference. Roll back application builds independently of stored data. This trial permits no publishing or changes to remote infrastructure.
