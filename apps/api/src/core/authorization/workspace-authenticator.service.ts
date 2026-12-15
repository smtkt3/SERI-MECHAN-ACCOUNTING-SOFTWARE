import { Injectable } from '@nestjs/common';
import { subscriptionsEnabled } from '../../config/subscription-mode';
import {
  workspaceAuthenticatorStateSchema,
  accessPolicySchema,
  type UpdateWorkspaceAuthenticator,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../database/database-lifecycle.service';
import { SecurityAuditWriterService } from '../security/security-audit-writer.service';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../tenancy/authenticated-context';

@Injectable()
export class WorkspaceAuthenticatorService {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly audit: SecurityAuditWriterService,
  ) {}

  async resolve(ctx: AuthenticatedRequestContext) {
    if (!ctx.tenantId || !ctx.scopeLevel)
      return {
        workspaceAuthenticator: undefined,
        sectionAccess: undefined,
        subscriptionAccess: undefined,
      };
    return this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
      const access = subscriptionsEnabled
        ? Prisma.sql`platform.subscription_access()`
        : Prisma.sql`'active'`;
      const [row] = await tx.$queryRaw<
        { access: string; state: unknown; policy: unknown; version: number }[]
      >(
        Prisma.sql`SELECT ${access} AS access, platform.workspace_authenticator_state() AS state, profile.policy, profile.version
          FROM (SELECT 1) x LEFT JOIN LATERAL (
            SELECT policy,version FROM platform.company_access_revisions
            WHERE tenant_id=${ctx.tenantId}::uuid AND company_id=${ctx.companyId}::uuid AND user_id=${ctx.userId}::uuid
            ORDER BY version DESC LIMIT 1
          ) profile ON true`,
      );
      return {
        subscriptionAccess: row?.access,
        workspaceAuthenticator: row?.state
          ? workspaceAuthenticatorStateSchema.parse(row.state)
          : undefined,
        sectionAccess: row?.policy
          ? { ...accessPolicySchema.parse(row.policy), version: row.version }
          : undefined,
      };
    });
  }

  async save(ctx: AuthenticatedRequestContext, input: UpdateWorkspaceAuthenticator) {
    return this.db.runInTenantTransaction(
      toDatabaseTenantScope(ctx),
      async (tx) => {
        const [row] = await tx.$queryRaw<
          {
            result: { error?: string; previous?: object; current?: object };
          }[]
        >(Prisma.sql`SELECT platform.save_workspace_authenticator(
        ${ctx.externalSubject}, ${ctx.mfaLevel}, ${input.version}::integer,
        ${input.mode}, ${input.verifyDraftPeriods}
      ) AS result`);
        const result = row?.result;
        if (!result) throw new Error('The authenticator policy command returned no result.');
        if (result.error) {
          const conflict = result.error === 'AUTHENTICATOR_POLICY_CONFLICT';
          throw new DomainRuleViolationError({
            code: result.error,
            slug: result.error.toLowerCase().replaceAll('_', '-'),
            statusCode: conflict ? 409 : 403,
            message: conflict
              ? 'The authenticator policy changed. Reload Settings and try again.'
              : result.error === 'MFA_ASSURANCE_REQUIRED'
                ? 'Verify your authenticator to change this policy.'
                : 'Only the installation administrator can change this policy.',
          });
        }
        await this.audit.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.userId,
          actorSubject: ctx.externalSubject,
          targetType: 'workspace_authenticator_policy',
          targetId: ctx.tenantId,
          action: 'identity.authenticator_policy.changed',
          outcome: 'success',
          correlationId: ctx.correlationId,
          reason: input.reason,
          metadata: { assurance: ctx.mfaLevel, previous: result.previous, current: result.current },
        });
        return workspaceAuthenticatorStateSchema.parse({
          ...result.current,
          installationAdministrator: true,
        });
      },
      { authenticatorPolicyUpdate: true },
    );
  }
}
