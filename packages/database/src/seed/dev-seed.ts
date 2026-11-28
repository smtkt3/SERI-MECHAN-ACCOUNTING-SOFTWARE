import { assertSafeLocalDatabaseUrl, createManagedPgPool } from '../connection';
import {
  BranchStatus,
  CompanyStatus,
  createPrismaClient,
  executeUnifiedPrismaTenantTransaction,
  TenantStatus,
} from '../prisma-transaction-contract';

/**
 * Deterministic synthetic development fixtures (Phase 02 Section 22).
 *
 * GOVERNANCE GUARANTEES:
 * - Strictly synthetic demo records ONLY (zero real Seri Mechan financial data,
 *   zero real customer/airline/employee records, zero Chart of Accounts before Phase 04).
 * - Environment-gated: refuses to run in staging/production or against any non-local host.
 * - Executes strictly under restricted `erp_app_runtime` through `executeUnifiedPrismaTenantTransaction`,
 *   exercising real RLS policies rather than bypassing them as superuser.
 * - Fully idempotent: safe to run repeatedly against a local development database.
 */
export const SYNTHETIC_DEV_TENANTS = {
  ALPHA: {
    id: '01937000-0000-7000-8000-000000000001',
    code: 'alpha-travel-demo',
    name: 'Alpha Travel Group (Synthetic Demo)',
    defaultTimezone: 'Asia/Kuala_Lumpur',
    companies: [
      {
        id: '01937000-0000-7000-8001-000000000001',
        code: 'ALPHA-MY-HQ',
        legalName: 'Alpha Travel Malaysia Sdn. Bhd. (Synthetic)',
        registrationNumber: 'SYNTH-MY-0001',
        baseCurrency: 'MYR',
        timezone: 'Asia/Kuala_Lumpur',
        branches: [
          {
            id: '01937000-0000-7000-8002-000000000001',
            code: 'KUL-HQ',
            name: 'Kuala Lumpur HQ (Synthetic)',
          },
          {
            id: '01937000-0000-7000-8002-000000000002',
            code: 'PEN-01',
            name: 'Penang Branch (Synthetic)',
          },
        ],
      },
      {
        id: '01937000-0000-7000-8001-000000000002',
        code: 'ALPHA-SG-SUB',
        legalName: 'Alpha Travel Singapore Pte. Ltd. (Synthetic)',
        registrationNumber: 'SYNTH-SG-0002',
        baseCurrency: 'SGD',
        timezone: 'Asia/Singapore',
        branches: [
          {
            id: '01937000-0000-7000-8002-000000000003',
            code: 'SIN-HQ',
            name: 'Singapore Main Office (Synthetic)',
          },
          {
            id: '01937000-0000-7000-8002-000000000004',
            code: 'SIN-AIRPORT',
            name: 'Changi Counter (Synthetic)',
          },
        ],
      },
    ],
  },
  BETA: {
    id: '01937000-0000-7000-8000-000000000002',
    code: 'beta-voyages-demo',
    name: 'Beta Voyages Holdings (Synthetic Demo)',
    defaultTimezone: 'Asia/Kuala_Lumpur',
    companies: [
      {
        id: '01937000-0000-7000-8001-000000000003',
        code: 'BETA-MY-HQ',
        legalName: 'Beta Voyages Malaysia Sdn. Bhd. (Synthetic)',
        registrationNumber: 'SYNTH-MY-0003',
        baseCurrency: 'MYR',
        timezone: 'Asia/Kuala_Lumpur',
        branches: [
          {
            id: '01937000-0000-7000-8002-000000000005',
            code: 'JHB-MAIN',
            name: 'Johor Bahru Main Branch (Synthetic)',
          },
        ],
      },
    ],
  },
} as const;

export interface DevSeedSummary {
  readonly tenantsUpserted: number;
  readonly companiesUpserted: number;
  readonly branchesUpserted: number;
}

export async function seedDevelopmentDatabase(
  connectionString: string,
  environment: string = process.env.NODE_ENV ?? 'development',
): Promise<DevSeedSummary> {
  assertSafeLocalDatabaseUrl(connectionString, environment, 'db:seed:dev');

  const pool = createManagedPgPool({
    connectionString,
    environment: environment === 'test' ? 'test' : 'development',
    maxConnections: 2,
    connectTimeoutMs: 5_000,
    applicationName: 'travel-erp-dev-seed',
  });
  const prisma = createPrismaClient(pool);

  let tenantsUpserted = 0;
  let companiesUpserted = 0;
  let branchesUpserted = 0;

  try {
    for (const tenantSpec of [SYNTHETIC_DEV_TENANTS.ALPHA, SYNTHETIC_DEV_TENANTS.BETA]) {
      await executeUnifiedPrismaTenantTransaction(
        prisma,
        { tenantId: tenantSpec.id },
        async (tx) => {
          await tx.tenant.upsert({
            where: { id: tenantSpec.id },
            update: {
              name: tenantSpec.name,
              defaultTimezone: tenantSpec.defaultTimezone,
              status: TenantStatus.active,
            },
            create: {
              id: tenantSpec.id,
              code: tenantSpec.code,
              name: tenantSpec.name,
              defaultTimezone: tenantSpec.defaultTimezone,
              status: TenantStatus.active,
            },
          });
          tenantsUpserted += 1;

          for (const companySpec of tenantSpec.companies) {
            await tx.company.upsert({
              where: { id: companySpec.id },
              update: {
                legalName: companySpec.legalName,
                registrationNumber: companySpec.registrationNumber,
                baseCurrency: companySpec.baseCurrency,
                timezone: companySpec.timezone,
                status: CompanyStatus.active,
              },
              create: {
                id: companySpec.id,
                tenantId: tenantSpec.id,
                code: companySpec.code,
                legalName: companySpec.legalName,
                registrationNumber: companySpec.registrationNumber,
                baseCurrency: companySpec.baseCurrency,
                timezone: companySpec.timezone,
                status: CompanyStatus.active,
              },
            });
            companiesUpserted += 1;

            for (const branchSpec of companySpec.branches) {
              await tx.branch.upsert({
                where: { id: branchSpec.id },
                update: {
                  name: branchSpec.name,
                  status: BranchStatus.active,
                },
                create: {
                  id: branchSpec.id,
                  tenantId: tenantSpec.id,
                  companyId: companySpec.id,
                  code: branchSpec.code,
                  name: branchSpec.name,
                  status: BranchStatus.active,
                },
              });
              branchesUpserted += 1;
            }
          }
        },
      );
    }

    return {
      tenantsUpserted,
      companiesUpserted,
      branchesUpserted,
    };
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

async function runCli(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    process.stderr.write(
      'ERROR: DATABASE_URL is required for local development seeding (must target local PostgreSQL as erp_app_runtime).\n',
    );
    process.exit(1);
  }

  const summary = await seedDevelopmentDatabase(
    connectionString,
    process.env.NODE_ENV ?? 'development',
  );
  process.stdout.write(
    `${JSON.stringify({ status: 'ok', seed: 'development-synthetic', ...summary })}\n`,
  );
}

if (require.main === module) {
  runCli().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Fatal dev seed error: ${message}\n`);
    process.exit(1);
  });
}
