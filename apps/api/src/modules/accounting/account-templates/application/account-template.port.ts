import type { ApplyAccountTemplateRequest } from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const ACCOUNT_TEMPLATE_REPOSITORY = Symbol('ACCOUNT_TEMPLATE_REPOSITORY');

export interface AccountTemplateSummaryDto {
  readonly id: string;
  readonly code: string;
  readonly templateVersion: string;
  readonly name: string;
  readonly description: string;
  readonly jurisdictionCode: string;
  readonly industryCode: string;
  readonly isAccountantApproved: boolean;
  readonly status: 'active' | 'deprecated';
  readonly itemCount: number;
}

export interface AccountTemplatePreviewDto {
  readonly template: AccountTemplateSummaryDto;
  readonly totalItems: number;
  readonly newAccountCount: number;
  readonly conflictingCodes: readonly string[];
  readonly canApplyWithoutConflicts: boolean;
  readonly items: readonly {
    readonly code: string;
    readonly parentCode: string | null;
    readonly name: string;
    readonly classification: string;
    readonly reportingSubcategory: string;
    readonly normalBalance: string;
    readonly isContra: boolean;
    readonly isPostingAccount: boolean;
    readonly isControlAccount: boolean;
    readonly suggestedControlPurpose: string | null;
    readonly conflict: boolean;
  }[];
}

export interface AccountTemplateApplyResultDto {
  readonly applicationId: string;
  readonly templateId: string;
  readonly templateCode: string;
  readonly templateVersion: string;
  readonly idempotencyKey: string;
  readonly replayed: boolean;
  readonly createdCount: number;
  readonly skippedCount: number;
}

export interface AccountTemplateRepositoryPort {
  listTemplates(): Promise<readonly AccountTemplateSummaryDto[]>;
  previewTemplate(
    ctx: ResolvedCompanyAccountingContext,
    templateId: string,
  ): Promise<AccountTemplatePreviewDto>;
  applyTemplate(
    ctx: ResolvedCompanyAccountingContext,
    templateId: string,
    input: ApplyAccountTemplateRequest,
    idempotencyKey: string,
  ): Promise<AccountTemplateApplyResultDto>;
}
