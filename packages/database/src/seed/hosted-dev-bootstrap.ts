import { randomUUID } from 'node:crypto';
import { assertApprovedHostedProjectTarget, createManagedPgPool } from '../connection';

/**
 * Controlled Hosted Development Bootstrap (`travel-accounting-erp-dev` ONLY — Phase 03A Section 19).
 *
 * SECURITY GUARDRAILS:
 * - Strictly refuses `staging` and `production` environments.
 * - Requires explicit `HOSTED_DEV_BOOTSTRAP_APPROVED=true` AND explicit `expectedProjectRef`
 *   matching BOTH `SUPABASE_URL` and `DIRECT_DATABASE_URL` (`erp_migrator`).
 * - Blocks known unrelated projects (e.g., School Management App `pkfvrkrfwrmtxeeaxzsg`).
 * - NEVER stores or accepts hardcoded administrator passwords — binds ONLY verified Supabase Auth
 *   UUID subjects provisioned through approved development identity workflows.
 * - Executes strictly through `erp_migrator` `bootstrap_upsert_*` procedures and appends
 *   `admin.bootstrap.provisioned` security audit events.
 * - Idempotent and safe to re-run without duplicating organisations or role assignments.
 */

export const PROHIBITED_UNRELATED_PROJECT_REFS: readonly string[] = [
  'pkfvrkrfwrmtxeeaxzsg', // Seri Mechan Smart School Management App (STRICTLY DO NOT TOUCH)
];

export const HOSTED_SYNTHETIC_DEV_ORGS = {
  ALPHA: {
    id: '01937000-0000-7400-8001-000000000001',
    code: 'erp-dev-alpha',
    name: 'Travel ERP Dev Tenant Alpha (Synthetic)',
    defaultTimezone: 'Asia/Kuala_Lumpur',
    companies: [
      {
        id: '01937000-0000-7400-8001-000000000011',
        code: 'DEV-MY-01',
        legalName: 'ERP Dev Travel MY Sdn. Bhd. (Synthetic)',
        registrationNumber: 'SYNTH-DEV-MY-01',
        baseCurrency: 'MYR',
        timezone: 'Asia/Kuala_Lumpur',
        branches: [
          {
            id: '01937000-0000-7400-8001-000000000111',
            code: 'DEV-KUL',
            name: 'Dev Kuala Lumpur Branch (Synthetic)',
          },
          {
            id: '01937000-0000-7400-8001-000000000112',
            code: 'DEV-PEN',
            name: 'Dev Penang Branch (Synthetic)',
          },
        ],
      },
      {
        id: '01937000-0000-7400-8001-000000000012',
        code: 'DEV-SG-01',
        legalName: 'ERP Dev Travel SG Pte. Ltd. (Synthetic)',
        registrationNumber: 'SYNTH-DEV-SG-01',
        baseCurrency: 'SGD',
        timezone: 'Asia/Singapore',
        branches: [
          {
            id: '01937000-0000-7400-8001-000000000121',
            code: 'DEV-SIN',
            name: 'Dev Singapore Branch (Synthetic)',
          },
        ],
      },
    ],
  },
  BETA: {
    id: '01937000-0000-7400-8002-000000000001',
    code: 'erp-dev-beta',
    name: 'Travel ERP Dev Tenant Beta (Synthetic)',
    defaultTimezone: 'Asia/Kuala_Lumpur',
    companies: [
      {
        id: '01937000-0000-7400-8002-000000000011',
        code: 'DEV-BETA-01',
        legalName: 'ERP Dev Beta Travel Sdn. Bhd. (Synthetic)',
        registrationNumber: 'SYNTH-DEV-BETA-01',
        baseCurrency: 'MYR',
        timezone: 'Asia/Kuala_Lumpur',
        branches: [
          {
            id: '01937000-0000-7400-8002-000000000111',
            code: 'DEV-JHB',
            name: 'Dev Johor Bahru Branch (Synthetic)',
          },
        ],
      },
    ],
  },
} as const;

export interface HostedDevUserBinding {
  readonly userId: string;
  readonly supabaseSubject: string;
  readonly displayName: string;
  readonly email: string;
  readonly isPlatformAdmin: boolean;
  readonly tenantId: string;
  readonly companyId: string | null;
  readonly branchId: string | null;
  readonly roleCode: string;
  readonly scopeLevel: 'platform' | 'tenant' | 'company' | 'branch';
}

export interface HostedDevBootstrapInput {
  readonly expectedProjectRef: string;
  readonly supabaseUrl: string;
  readonly directDatabaseUrl: string;
  readonly sslRootCertPath?: string;
  readonly environment: string;
  readonly explicitlyApproved: boolean;
  readonly users: readonly HostedDevUserBinding[];
}

export interface HostedDevBootstrapResult {
  readonly projectRef: string;
  readonly tenantsUpserted: number;
  readonly usersBound: number;
}

export async function runHostedDevBootstrap(
  input: HostedDevBootstrapInput,
): Promise<HostedDevBootstrapResult> {
  if (!input.explicitlyApproved) {
    throw new Error(
      'Hosted dev bootstrap requires explicit approval flag (HOSTED_DEV_BOOTSTRAP_APPROVED=true).',
    );
  }
  if (input.environment === 'production' || input.environment === 'staging') {
    throw new Error(
      `Refusing to execute hosted dev bootstrap in "${input.environment}" environment. Development ONLY.`,
    );
  }

  assertApprovedHostedProjectTarget({
    expectedProjectRef: input.expectedProjectRef,
    supabaseUrl: input.supabaseUrl,
    directDatabaseUrl: input.directDatabaseUrl,
    prohibitedProjectRefs: PROHIBITED_UNRELATED_PROJECT_REFS,
  });

  const pool = createManagedPgPool({
    connectionString: input.directDatabaseUrl,
    environment: 'development',
    maxConnections: 2,
    connectTimeoutMs: 10_000,
    applicationName: 'travel-erp-hosted-dev-bootstrap',
    sslRootCertPath: input.sslRootCertPath,
  });

  let tenantsUpserted = 0;
  let usersBound = 0;

  try {
    for (const tenant of Object.values(HOSTED_SYNTHETIC_DEV_ORGS)) {
      await pool.query(
        `SELECT platform.bootstrap_upsert_tenant_hierarchy($1::uuid, $2, $3, $4, $5::jsonb)`,
        [
          tenant.id,
          tenant.code,
          tenant.name,
          tenant.defaultTimezone,
          JSON.stringify(tenant.companies),
        ],
      );
      tenantsUpserted += 1;
    }

    for (const user of input.users) {
      await pool.query(
        `SELECT platform.bootstrap_upsert_user_access(
          $1::uuid, $2, $3, $4::boolean, 'supabase', $5,
          $6::uuid, $7::uuid, $8::uuid, $9, $10::platform.access_scope_level,
          $11::uuid, $12::uuid, $13::uuid, $14::uuid, $15::uuid, $16::uuid
        )`,
        [
          user.userId,
          user.displayName,
          user.email,
          user.isPlatformAdmin,
          user.supabaseSubject,
          user.tenantId,
          user.companyId,
          user.branchId,
          user.roleCode,
          user.scopeLevel,
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ],
      );
      usersBound += 1;
    }

    return {
      projectRef: input.expectedProjectRef,
      tenantsUpserted,
      usersBound,
    };
  } finally {
    await pool.end();
  }
}
