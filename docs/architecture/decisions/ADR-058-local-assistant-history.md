# ADR-058 — Private local Seri AI history and application guidance

Approved by the owner on 22 December 2026 for localhost. Extends ADR-056 and ADR-057 only for MY 4866, BD 4868 and Super Admin 4867. No hosted or GitHub release.

## Decision

Persist private conversations and optional preferences in local PostgreSQL. Use the two existing installations. MY and BD use their own installation. The console uses a separate encrypted operator namespace with a distinct key and login on the local MY installation. The operator login has no country history, ERP or support privileges. No history on the subscriber service or remote Supabase.

Use the authenticated server adapters as in ADR-056 with dedicated restricted local logins. Grant only schema usage and execution of the history function. No access to tables, privileged roles or the accounting engine. Enforce row security and partition by portal and a server-derived identity bound to verified user, tenant, company, branch and effective access. The console verifies its own owner subject, session, MFA and role. Recheck authorization on every operation. Never accept a user-supplied scope. An access change must not reveal earlier messages. In-memory context remains short-lived. Only deliberately resumed history contributes context.

Use authenticated encryption for titles, messages and preferences, with fresh nonces, scope binding and separate local keys outside the repository and data dumps. Keep protected key recovery material separate from encrypted backups. Avoid secrets in titles or logs. Allow individual users to search, export, pin, rename, archive, resume and delete their own conversations. Clearing live history does not rewrite backups. Label old numbers as snapshots and fetch current figures again on new questions. Do not promise recovery of previously discarded sessions.

Retrieve help from local, versioned application content filtered to visible sections. Only supported structured questions reach the loopback model. No private conversations, customer data, ledger figures or secrets sent to inference. Use existing permission-checked reports for financial facts, exact decimals and source links. Never run model-generated queries, actions or URLs. Page diagnostics may use safe validation labels, never form values. Keep Calendar drafts subject to explicit review. No external AI, paid services, outbound messages or new public endpoints.

## Verification and rollback

Use disposable PostgreSQL, synthetic messages and isolated browser profiles for write tests. Check cross-user and branch denial, permission changes, encryption, replay conflicts, failed saves, backup restoration, session expiry, context switching, multilingual questions and unavailable inference. Use additive migrations only. Preserve existing data and rollback builds. Disable by removing local configuration and revoking the dedicated functions. Do not alter remote services, hosted credentials or historical ledger entries.
