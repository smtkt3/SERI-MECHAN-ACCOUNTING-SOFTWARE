import { Inject, Injectable } from '@nestjs/common';
import type { ApplyAccountTemplateRequest } from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  ACCOUNT_TEMPLATE_REPOSITORY,
  type AccountTemplateApplyResultDto,
  type AccountTemplatePreviewDto,
  type AccountTemplateRepositoryPort,
  type AccountTemplateSummaryDto,
} from './account-template.port';

@Injectable()
export class AccountTemplatesService {
  constructor(
    @Inject(ACCOUNT_TEMPLATE_REPOSITORY)
    private readonly repo: AccountTemplateRepositoryPort,
  ) {}

  async list(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly AccountTemplateSummaryDto[] }> {
    assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listTemplates();
    return { items };
  }

  async preview(
    ctx: AuthenticatedRequestContext,
    templateId: string,
  ): Promise<AccountTemplatePreviewDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.read',
      allowBranchRead: true,
    });
    return this.repo.previewTemplate(scope, templateId);
  }

  async apply(
    ctx: AuthenticatedRequestContext,
    templateId: string,
    input: ApplyAccountTemplateRequest,
    rawIdempotencyKey?: string,
  ): Promise<AccountTemplateApplyResultDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.import',
      requireMfa: true,
    });
    const effectiveKey =
      rawIdempotencyKey && rawIdempotencyKey.trim().length > 0
        ? rawIdempotencyKey.trim().slice(0, 128)
        : `template:${templateId}:${input.conflictStrategy}`;
    return this.repo.applyTemplate(scope, templateId, input, effectiveKey);
  }
}
