import { randomUUID } from 'node:crypto';
import { assertSafeLocalDatabaseUrl, createManagedPgPool } from '../connection';
import { SYNTHETIC_DEV_TENANTS } from './dev-seed';

/**
 * Deterministic synthetic development IAM identities for local testing only (Phase 03 Section 22).
 *
 * SECURITY GUARANTEES:
 * - ZERO passwords or secret credentials stored or generated.
 * - Environment-gated via `assertSafeLocalDatabaseUrl` — refuses staging/production and non-local hosts.
 * - Executes strictly via `platform.bootstrap_upsert_user_access` under `erp_migrator` session
 *   (`DIRECT_DATABASE_URL`), never exposed via any HTTP API endpoint.
 * - Records `admin.bootstrap.provisioned` security audit events for every bootstrapped identity.
 */
export const SYNTHETIC_DEV_USERS = {
  ALPHA_TENANT_ADMIN: {
    userId: '01937000-0000-7300-8000-000000000001',
    subject: 'synth-sub-alpha-tenant-admin',
    displayName: 'Alpha Tenant Admin (Synthetic)',
    email: 'tenant.admin@alpha-demo.invalid',
    isPlatformAdmin: false,
    tenantId: SYNTHETIC_DEV_TENANTS.ALPHA.id,
    companyId: null as string | null,
    branchId: null as string | null,
    roleCode: 'tenant_admin',
    scopeLevel: 'tenant' as const,
  },
  ALPHA_MY_COMPANY_ADMIN: {
    userId: '01937000-0000-7300-8000-000000000002',
    subject: 'synth-sub-alpha-my-company-admin',
    displayName: 'Alpha MY Company Admin (Synthetic)',
    email: 'company.admin.my@alpha-demo.invalid',
    isPlatformAdmin: false,
    tenantId: SYNTHETIC_DEV_TENANTS.ALPHA.id,
    companyId: SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id,
    branchId: null as string | null,
    roleCode: 'company_admin',
    scopeLevel: 'company' as const,
  },
  ALPHA_KUL_BRANCH_MANAGER: {
    userId: '01937000-0000-7300-8000-000000000003',
    subject: 'synth-sub-alpha-kul-branch-mgr',
    displayName: 'Alpha KUL Branch Manager (Synthetic)',
    email: 'branch.kul@alpha-demo.invalid',
    isPlatformAdmin: false,
    tenantId: SYNTHETIC_DEV_TENANTS.ALPHA.id,
    companyId: SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id,
    branchId: SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[0].id,
    roleCode: 'branch_manager',
    scopeLevel: 'branch' as const,
  },
  ALPHA_MY_EXTERNAL_AUDITOR: {
    userId: '01937000-0000-7300-8000-000000000004',
    subject: 'synth-sub-alpha-my-auditor',
    displayName: 'Alpha MY External Auditor (Synthetic)',
    email: 'auditor.my@alpha-demo.invalid',
    isPlatformAdmin: false,
    tenantId: SYNTHETIC_DEV_TENANTS.ALPHA.id,
    companyId: SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id,
    branchId: null as string | null,
    roleCode: 'external_auditor',
    scopeLevel: 'company' as const,
  },
  BETA_TENANT_ADMIN: {
    userId: '01937000-0000-7300-8000-000000000005',
    subject: 'synth-sub-beta-tenant-admin',
    displayName: 'Beta Tenant Admin (Synthetic)',
    email: 'tenant.admin@beta-demo.invalid',
    isPlatformAdmin: false,
    tenantId: SYNTHETIC_DEV_TENANTS.BETA.id,
    companyId: null as string | null,
    branchId: null as string | null,
    roleCode: 'tenant_admin',
    scopeLevel: 'tenant' as const,
  },
  ALPHA_KUL_CASHIER: {
    userId: '01937000-0000-7300-8000-000000000006',
    subject: 'synth-sub-alpha-kul-cashier',
    displayName: 'Alpha KUL Cashier (Synthetic)',
    email: 'cashier.kul@alpha-demo.invalid',
    isPlatformAdmin: false,
    tenantId: SYNTHETIC_DEV_TENANTS.ALPHA.id,
    companyId: SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].id,
    branchId: SYNTHETIC_DEV_TENANTS.ALPHA.companies[0].branches[0].id,
    roleCode: 'cashier',
    scopeLevel: 'branch' as const,
  },
} as const;

export interface DevIamBootstrapSummary {
  readonly usersBootstrapped: number;
}

export async function bootstrapDevelopmentIam(
  directMigratorConnectionString: string,
  environment: string = process.env.NODE_ENV ?? 'development',
): Promise<DevIamBootstrapSummary> {
  assertSafeLocalDatabaseUrl(directMigratorConnectionString, environment, 'db:bootstrap:dev-iam');

  const pool = createManagedPgPool({
    connectionString: directMigratorConnectionString,
    environment: environment === 'test' ? 'test' : 'development',
    maxConnections: 2,
    connectTimeoutMs: 5_000,
    applicationName: 'travel-erp-dev-iam-bootstrap',
  });

  let usersBootstrapped = 0;

  try {
    for (const userSpec of Object.values(SYNTHETIC_DEV_USERS)) {
      await pool.query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, $2, $3, $4::boolean, 'supabase', $5,
          $6::uuid, $7::uuid, $8::uuid, $9, $10::platform.access_scope_level,
          $11::uuid, $12::uuid, $13::uuid, $14::uuid, $15::uuid, $16::uuid
        )`,
        [
          userSpec.userId,
          userSpec.displayName,
          userSpec.email,
          userSpec.isPlatformAdmin,
          userSpec.subject,
          userSpec.tenantId,
          userSpec.companyId,
          userSpec.branchId,
          userSpec.roleCode,
          userSpec.scopeLevel,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );
      usersBootstrapped += 1;
    }

    return { usersBootstrapped };
  } finally {
    await pool.end();
  }
}

async function runCli(): Promise<void> {
  const connectionString = process.env.DIRECT_DATABASE_URL;
  if (!connectionString) {
    process.stderr.write(
      'ERROR: DIRECT_DATABASE_URL (local erp_migrator) is required for local development IAM bootstrap.\n',
    );
    process.exit(1);
  }

  const summary = await bootstrapDevelopmentIam(
    connectionString,
    process.env.NODE_ENV ?? 'development',
  );
  process.stdout.write(
    `${JSON.stringify({ status: 'ok', bootstrap: 'development-synthetic-iam', ...summary })}\n`,
  );
}

if (require.main === module) {
  runCli().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Fatal dev IAM bootstrap error: ${message}\n`);
    process.exit(1);
  });
}
