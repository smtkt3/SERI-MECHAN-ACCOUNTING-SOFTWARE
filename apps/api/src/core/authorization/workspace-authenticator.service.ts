import { Injectable } from '@nestjs/common';
import { privateMalaysia, subscriptionsEnabled } from '../../config/subscription-mode';
import { ApiConfigService } from '../../config/api-config.service';
import { developmentDhaka, expectedEdition } from '../../config/company-edition';
import { verifyCompanyLocale } from '../tenancy/company-edition';
import {
  workspaceAuthenticatorStateSchema,
  accessPolicySchema,
  limitToBranches,
  type BranchView,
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
    private readonly config: ApiConfigService,
  ) {}

  async resolve(ctx: AuthenticatedRequestContext, requested?: string) {
    if (!ctx.tenantId || !ctx.scopeLevel)
      return {
        companyLocale: undefined,
        workspaceAuthenticator: undefined,
        sectionAccess: undefined,
        subscriptionAccess: undefined,
        subscriptionCutoff: undefined,
      };
    const checkEdition =
      expectedEdition && (ctx.scopeLevel === 'company' || ctx.scopeLevel === 'branch')
        ? expectedEdition
        : undefined;
    const policies = await this.db.readWorkspacePolicy(
      toDatabaseTenantScope(ctx),
      async (query) => {
        // Fetch in the existing policy round trip under the verified transaction scope.
        const locale = checkEdition
          ? Prisma.sql`(SELECT jsonb_build_object('edition', e.edition, 'baseCurrency', c.base_currency, 'timezone', c.timezone)
          FROM platform.company_editions e INNER JOIN platform.companies c
            ON c.tenant_id=e.tenant_id AND c.id=e.company_id AND c.status='active'
          WHERE e.tenant_id=${ctx.tenantId}::uuid AND e.company_id=${ctx.companyId}::uuid)`
          : Prisma.sql`NULL::jsonb`;
        const cutoff = subscriptionsEnabled
          ? Prisma.sql`platform.subscription_cutoff()::text`
          : Prisma.sql`NULL::text`;
        // Standalone installations deliberately get 'active' when no subscription
        // exists. The private MY portal also needs a real matching subscription.
        // The existing scoped portal function verifies the subject and company
        // using INTO STRICT. Do not return its contact data to the application.
        const access = privateMalaysia
          ? Prisma.sql`(SELECT CASE WHEN s.state IN ('active','read') THEN
              CASE WHEN platform.subscriber_portal(${ctx.externalSubject}::text) IS NOT NULL
              THEN s.state ELSE 'blocked' END ELSE 'blocked' END
              FROM (SELECT platform.subscription_access() AS state) s)`
          : subscriptionsEnabled
            ? Prisma.sql`platform.subscription_access()`
            : Prisma.sql`'active'`;
        const [row] = await query<{
          database: string;
          locale: unknown;
          cutoff: string | null;
          access: string;
          state: unknown;
          policy: unknown;
          branches: string[] | null;
          choices: BranchView['choices'];
          version: number;
        }>(
          Prisma.sql`SELECT current_database() AS database, ${locale} AS locale, ${cutoff} AS cutoff, ${access} AS access, platform.workspace_authenticator_state() AS state, profile.policy, profile.version, platform.staff_branch_ids() AS branches,
          coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'code',b.code,'name',b.name) ORDER BY b.code)
            FROM platform.branches b WHERE b.tenant_id=${ctx.tenantId}::uuid AND b.company_id=${ctx.companyId}::uuid AND b.status='active'),'[]'::jsonb) AS choices
          FROM (SELECT 1) x LEFT JOIN LATERAL (
            SELECT policy,version FROM platform.company_access_revisions
            WHERE tenant_id=${ctx.tenantId}::uuid AND company_id=${ctx.companyId}::uuid AND user_id=${ctx.userId}::uuid
            ORDER BY version DESC LIMIT 1
          ) profile ON true`,
        ).catch((error: unknown) => {
          if (
            privateMalaysia &&
            error instanceof Error &&
            'code' in error &&
            error.code === 'P0002'
          )
            throw new DomainRuleViolationError({
              statusCode: 403,
              slug: 'subscription-inactive',
              code: 'SUBSCRIPTION_INACTIVE',
              message: 'A Malaysia subscription is required for this company.',
            });
          throw error;
        });
        const localTransactionTest =
          !subscriptionsEnabled &&
          !ctx.isPlatformAdmin &&
          this.config.invitationDeliveryMode === 'local_capture' &&
          (this.config.nodeEnv === 'test' || this.config.nodeEnv === 'development') &&
          !!this.config.databaseUrl &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(this.config.databaseUrl).hostname) &&
          ((row?.database === 'erp_phase07_browser' &&
            ctx.tenantId === '01937000-0000-7000-8000-000000000001') ||
            (expectedEdition === 'BD' &&
              process.env.ERP_BD_LOCAL_WORKSPACE === '1' &&
              row?.database === 'seri_bd_development' &&
              ctx.tenantId === developmentDhaka.tenantId &&
              ctx.companyId === developmentDhaka.companyId));
        const isCompany = ctx.scopeLevel === 'company';
        const policy = row?.policy
          ? { ...accessPolicySchema.parse(row.policy), version: row.version }
          : undefined;
        const assigned = isCompany
          ? (row?.branches ?? (policy?.scope === 'branch' ? [] : null))
          : null;
        const choices = (row?.choices ?? []).filter((b) => !assigned || assigned.includes(b.id));
        const selected = requested ?? (assigned ? choices[0]?.id : undefined);
        if (requested && (!isCompany || !choices.some((b) => b.id === requested)))
          throw new DomainRuleViolationError({
            statusCode: 403,
            slug: 'branch-access-denied',
            code: 'BRANCH_ACCESS_DENIED',
            message: 'Choose an active branch assigned to your account.',
          });
        return {
          branchView: isCompany
            ? { id: selected ?? null, companyWide: assigned === null, choices }
            : undefined,
          companyLocale: checkEdition
            ? (verifyCompanyLocale(checkEdition, row?.locale) ?? undefined)
            : undefined,
          subscriptionCutoff: row?.cutoff,
          subscriptionAccess: row?.access,
          workspaceAuthenticator: row?.state
            ? {
                ...workspaceAuthenticatorStateSchema.parse(row.state),
                localTransactionTest: localTransactionTest ? (true as const) : undefined,
              }
            : undefined,
          sectionAccess: limitToBranches(
            policy,
            assigned ? (selected ? [selected] : []) : undefined,
          ),
        };
      },
    );
    if (checkEdition && !policies.companyLocale) {
      await this.denyEditionAccess(ctx);
    }
    return policies;
  }

  async denyEditionAccess(
    ctx: AuthenticatedRequestContext | null,
    reason: 'denied' | 'step-up' = 'denied',
  ): Promise<never> {
    const stepUp = reason === 'step-up';
    if (ctx)
      await this.audit.recordStandalone({
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        branchId: ctx.branchId,
        actorUserId: ctx.userId,
        actorSubject: ctx.externalSubject,
        targetType: 'company',
        targetId: ctx.companyId,
        action: stepUp ? 'authz.mfa.denied' : 'auth.scope.denied',
        outcome: 'denied',
        correlationId: ctx.correlationId,
        reason: stepUp ? 'INSUFFICIENT_AAL_AAL1' : 'EDITION_ACCESS_DENIED',
      });
    if (stepUp)
      throw new DomainRuleViolationError({
        statusCode: 403,
        slug: 'mfa-assurance-required',
        code: 'MFA_ASSURANCE_REQUIRED',
        message: 'Verify your authenticator to continue.',
      });
    throw new DomainRuleViolationError({
      statusCode: 403,
      slug: 'edition-access-denied',
      code: 'EDITION_ACCESS_DENIED',
      message: 'This operation is unavailable for the selected workspace.',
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
