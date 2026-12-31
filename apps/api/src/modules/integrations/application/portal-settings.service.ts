import { Inject, Injectable } from '@nestjs/common';
import type {
  CompanyPrinting,
  BrandQuery,
  CompanyPortalSettings,
  UpdateCompanyPortalSettings,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const PORTAL_SETTINGS_REPOSITORY = Symbol('PORTAL_SETTINGS_REPOSITORY');

export interface PortalSettingsRepository {
  printing(ctx: AuthenticatedRequestContext, query: BrandQuery): Promise<CompanyPrinting>;
  savePrinting(ctx: AuthenticatedRequestContext, input: CompanyPrinting): Promise<CompanyPrinting>;
  get(ctx: AuthenticatedRequestContext): Promise<CompanyPortalSettings>;
  update(
    ctx: AuthenticatedRequestContext,
    request: UpdateCompanyPortalSettings,
  ): Promise<CompanyPortalSettings>;
}

@Injectable()
export class PortalSettingsService {
  constructor(
    @Inject(PORTAL_SETTINGS_REPOSITORY) private readonly repository: PortalSettingsRepository,
  ) {}

  private authorize(
    ctx: AuthenticatedRequestContext,
    permission: 'platform.company.read' | 'platform.company.update',
  ) {
    if (
      !ctx.tenantId ||
      !ctx.companyId ||
      ctx.scopeLevel !== 'company' ||
      !ctx.effectivePermissions.has(permission)
    ) {
      throw new DomainRuleViolationError({
        statusCode: 403,
        code: 'INSUFFICIENT_SCOPE',
        slug: 'insufficient-scope',
        message: 'Portal settings require access to the selected legal company.',
      });
    }
  }

  printing(ctx: AuthenticatedRequestContext, query: BrandQuery) {
    this.authorize(
      ctx,
      query.document === 'settings' ? 'platform.company.update' : 'platform.company.read',
    );
    return this.repository.printing(ctx, query);
  }
  savePrinting(ctx: AuthenticatedRequestContext, input: CompanyPrinting) {
    this.authorize(ctx, 'platform.company.update');
    return this.repository.savePrinting(ctx, input);
  }
  get(ctx: AuthenticatedRequestContext) {
    this.authorize(ctx, 'platform.company.read');
    return this.repository.get(ctx);
  }

  update(ctx: AuthenticatedRequestContext, request: UpdateCompanyPortalSettings) {
    this.authorize(ctx, 'platform.company.update');
    return this.repository.update(ctx, request);
  }
}
