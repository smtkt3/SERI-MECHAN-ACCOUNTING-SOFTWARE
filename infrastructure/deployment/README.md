# Deployment Infrastructure (`infrastructure/deployment`)

Target initial deployment platform: **Railway** (or equivalent managed container hosting) for stateless `apps/api` and `apps/worker` containers behind **Cloudflare** (DNS/WAF/TLS), connecting to isolated Dev/Staging/Production **Supabase** projects (ADR-023).

For the Cloudflare staging deployment, use the [Cloudflare Access and Tunnel runbook](cloudflare-staging/README.md) with a private Docker origin and a separate Supabase staging project.

The [Phase 07A staging proposal](../../docs/architecture/phase-07a-application-staging-proposal.md) defines separate public Next.js and private NestJS services, internal TLS, one web process, database connection limits and application rollback. A staging project and public application rollout require separate approval.

Deployment manifests and release runbooks will be finalised in Phase 02 prior to Staging provisioning.
