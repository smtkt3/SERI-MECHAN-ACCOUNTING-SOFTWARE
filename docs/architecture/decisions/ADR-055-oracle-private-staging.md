# ADR-055 — Private MY, BD and Super Admin staging on Oracle Always Free

**Proposed · 21 December 2026.** The owner selected Oracle Always Free for the three staging sites. This supersedes the PC hosting restriction in [ADR-054](ADR-054-private-country-rehearsal.md) only after acceptance. All isolation, identity, email and synthetic-data restrictions remain in force. No production migration, billing upgrade, new spending, Railway changes or changes to the installed workspaces.

## Decision requested

Host the current private rehearsal in one Linux Arm64 VM in the owner's Oracle home region. Keep three separate services behind the existing Cloudflare boundaries. Use one private Docker project and PostgreSQL volume per country. Preserve separate Supabase Auth databases, runtime roles, mail archives and keys. The console manages the synthetic MY subscriber service only. Keep BD independent. Do not provision a second free account or share a production project.

- Limit compute to one Always Free eligible VM.Standard.A1.Flex at 2 OCPUs and 12 GB, subject to remaining account quota. Even a 31-day month uses at most 1,488 OCPU-hours and 8,928 GB-hours at those settings. Check the account's total usage first. Use an eligible Linux image, a 50 GB boot disk and initially one 50 GB data disk within the combined free quota. Stop on an unavailable shape, uncertain cost or paid dependency. Trial credits are temporary.
- Allow outbound Cloudflare Tunnel connections. Expose no public database, API, Docker, metrics or direct web ports. Authorize management only through a restricted operator channel. Preserve application login for MY and BD, Google Access for the one authorized operator on every Admin path, and app MFA. Keep signed webhook validation and the one approved staging inbox.
- Use Linux-managed, least-privilege secret files with fresh host credentials. Windows DPAPI is tied to the PC. Never commit or upload those profiles, raw database dumps, environment files or private keys. Rewrap only the necessary authorized staging secrets. Keep backup recovery keys separately. Revoke old sessions and reissue outstanding account links as needed.
- Build the API and all three portal images for Arm64 from one verified GitHub revision. Review the separate historical image tags in the gateway and archive overlays. Do not reuse local x86 image layers or Windows paths. Keep the installed PC release intact for recovery.

## Migration and acceptance

1. Before external transfer, take encrypted, separately labelled backups of the two synthetic ERP databases and their two identity databases. Include journal history, subscriber state, Email Centre and its dispatch identifiers. Inventory any external files and preserve role ownership and grants. Test a full restore in isolated storage. No installed, production or real customer records may be copied.
2. Rehearse on private networks with delivery disabled and fresh storage. Verify role restrictions, country separation, logins, MFA, reports, journal counts and totals, email history and signed delivery updates. Check liveness and dependency readiness separately. Test restart after a host reboot, resource limits and a recovery from an encrypted off-host backup.
3. During cutover, freeze writes, stop both original reminder schedulers and reconcile in-flight mail. Take and verify a final backup. Fence the old origin before switching traffic. Never let independent databases answer through replicas of the same tunnel or let two schedulers send. Preserve working DNS, cookie boundaries, Google Access and webhook routes.
4. Require all three sites to pass authorization, data and readiness checks through Cloudflare with the PC connectors stopped. Verify reminders at 09:00 in Kuala Lumpur and Dhaka with the approved inbox only. Recheck after a full day. Monitor externally, including last successful encrypted backup and scheduler activity.
5. Before reopening writes, any failed check returns traffic and schedules exclusively to the unchanged PC. After new writes, first freeze both sides and reconcile or restore the newer state to an isolated recovery target. Never return to a stale database. Retain the prior installation until verified recovery and owner sign-off.

## Limits

This is a best-effort 24-hour staging target. Both connectors on one VM share its failure risk. Oracle can reclaim idle resources and free capacity can be exhausted. Do not generate artificial usage to retain an instance. Maintain independent encrypted backups and a tested recovery path before relying on this host. A production availability commitment requires a separate decision.

See [Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) and [Free Tier conditions](https://www.oracle.com/cloud/free/faq/).
