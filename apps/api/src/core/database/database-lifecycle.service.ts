import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { getCurrentCorrelationId } from '@erp/observability';
import { redactConnectionUrl } from '@erp/config';
import type { DependencyCheckResult } from '@erp/contracts';
import {
  createManagedPgPool,
  createPrismaClient,
  executeUnifiedPrismaTenantTransaction,
  inspectPostgresConnectionUrl,
  probeDatabaseReadiness,
  type DatabaseTenantScope,
  Prisma,
  type PrismaClient,
  type UnifiedPrismaTransactionOptions,
} from '@erp/database';
import type { Pool } from 'pg';
import { ApiConfigService } from '../../config/api-config.service';
import { RuntimeMetrics } from '../runtime-metrics';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { getCurrentAuthenticatedContext } from '../tenancy/authenticated-context';

@Injectable()
export class DatabaseLifecycleService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseLifecycleService.name);
  private readonly pool: Pool | null;
  private readonly prismaClient: PrismaClient | null;
  private readonly isConfigured: boolean;
  private readonly redactedTarget: string;

  constructor(
    private readonly config: ApiConfigService,
    private readonly metrics: RuntimeMetrics = new RuntimeMetrics(),
  ) {
    const dbUrl = this.config.databaseUrl;
    this.redactedTarget = redactConnectionUrl(dbUrl);

    if (!dbUrl) {
      this.pool = null;
      this.prismaClient = null;
      this.isConfigured = false;
      this.logger.warn(
        'DATABASE_URL is not configured. API liveness remains available, while readiness will report database=unconfigured.',
      );
      return;
    }

    const inspection = inspectPostgresConnectionUrl(dbUrl);
    if (inspection.mode === 'supabase_transaction_pooler' && !inspection.pgbouncerFlagPresent) {
      this.logger.warn(
        { target: this.redactedTarget },
        'Supabase Supavisor Transaction Pooler URL detected without ?pgbouncer=true; ensure named prepared statements are disabled or Supavisor native prepared statements are explicitly enabled.',
      );
    }

    this.pool = createManagedPgPool({
      connectionString: dbUrl,
      environment: this.config.nodeEnv,
      maxConnections: this.config.databasePoolMax,
      connectTimeoutMs: this.config.databaseConnectTimeoutMs,
      statementTimeoutMs: this.config.databaseStatementTimeoutMs,
      queryTimeoutMs: this.config.databaseQueryTimeoutMs,
      applicationName: this.config.otelServiceName,
      sslRootCertPath: this.config.databaseSslRootCertPath,
      onPoolError: (error) => {
        this.logger.error(
          {
            target: this.redactedTarget,
            errorName: error.name,
          },
          'Unexpected idle PostgreSQL pool client error handled safely',
        );
      },
    });
    this.prismaClient = createPrismaClient(this.pool);
    this.isConfigured = true;

    this.logger.log(
      {
        mode: inspection.mode,
        target: this.redactedTarget,
        tlsRequired: inspection.tlsRequired,
        maxPool: this.config.databasePoolMax,
        statementTimeoutMs: this.config.databaseStatementTimeoutMs,
      },
      'PostgreSQL runtime pool and Prisma client initialised (no migrations auto-executed on startup)',
    );
  }

  getPool(): Pool | null {
    return this.pool;
  }

  getPrismaClient(): PrismaClient | null {
    return this.prismaClient;
  }

  requirePool(): Pool {
    if (!this.pool) {
      throw new Error('PostgreSQL runtime pool is not configured.');
    }
    return this.pool;
  }

  requirePrismaClient(): PrismaClient {
    if (!this.prismaClient) {
      throw new Error('Prisma runtime client is not configured.');
    }
    return this.prismaClient;
  }

  async runInTenantTransaction<TResult>(
    scope: DatabaseTenantScope,
    callback: (tx: Prisma.TransactionClient) => Promise<TResult>,
    options?: UnifiedPrismaTransactionOptions & { authenticatorPolicyUpdate?: boolean },
  ): Promise<TResult> {
    const started = performance.now();
    try {
      const result = await executeUnifiedPrismaTenantTransaction(
        this.requirePrismaClient(),
        scope,
        async (tx) => {
          const auth = getCurrentAuthenticatedContext();
          if (
            auth?.branchView?.id &&
            auth.tenantId === scope.tenantId &&
            auth.companyId === scope.companyId &&
            auth.userId === scope.actorId
          ) {
            await tx.$queryRaw(
              Prisma.sql`SELECT set_config('app.operating_branch',${auth.branchView.id},true)`,
            );
          }
          if (
            !options?.authenticatorPolicyUpdate &&
            auth?.workspaceAuthenticator?.mode === 'off' &&
            auth.mfaLevel === 'aal1' &&
            auth.tenantId === scope.tenantId &&
            auth.userId === scope.actorId
          ) {
            const [row] = await tx.$queryRaw<{ allowed: boolean }[]>(
              Prisma.sql`SELECT platform.workspace_assurance_satisfied(${auth.mfaLevel}) AS allowed`,
            );
            if (!row?.allowed)
              throw new DomainRuleViolationError({
                code: 'MFA_ASSURANCE_REQUIRED',
                statusCode: 403,
                slug: 'mfa-assurance-required',
                message: 'The workspace verification policy changed. Verify before continuing.',
              });
          }
          return callback(tx);
        },
        options,
      );
      this.metrics.transaction(scope, performance.now() - started, true);
      return result;
    } catch (error) {
      this.metrics.transaction(scope, performance.now() - started, false);
      const cause = error as {
        code?: string;
        meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } };
      } | null;
      const state =
        cause?.meta?.driverAdapterError?.cause?.originalCode ?? cause?.meta?.code ?? cause?.code;
      this.logger.warn(
        {
          event: 'database.transaction.failed',
          correlationId: getCurrentCorrelationId(),
          pid: process.pid,
          isolation: options?.isolationLevel,
          elapsedMs: Math.round(performance.now() - started),
          databaseCode:
            typeof state === 'string' && /^[A-Z0-9]{5}$/.test(state) ? state : undefined,
          errorClass:
            error instanceof Error && /^[a-zA-Z]{1,60}$/.test(error.name)
              ? error.name
              : 'DatabaseError',
          poolTotal: this.pool?.totalCount,
          poolWaiting: this.pool?.waitingCount,
        },
        'Database transaction failed',
      );
      throw error;
    }
  }

  async checkReadiness(): Promise<DependencyCheckResult> {
    return probeDatabaseReadiness({
      pool: this.pool,
      isConfigured: this.isConfigured,
      timeoutMs: this.config.databaseHealthTimeoutMs,
      sanitizeErrors: this.config.isHardenedEnv,
      onProbeFailure: (error) => {
        this.logger.warn(
          {
            target: this.redactedTarget,
            errorName: error.name,
          },
          'PostgreSQL readiness probe failed',
        );
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.prismaClient) {
      await this.prismaClient.$disconnect();
    }
    if (this.pool) {
      await this.pool.end();
      this.logger.log('PostgreSQL runtime pool closed cleanly');
    }
  }
}
