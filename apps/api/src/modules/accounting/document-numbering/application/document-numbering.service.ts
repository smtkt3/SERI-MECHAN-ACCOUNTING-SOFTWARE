import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateDocumentNumberingPolicyRequest,
  DocumentNumberingPolicyDto,
  PreviewDocumentNumberQuery,
  UpdateDocumentNumberingPolicyRequest,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  DOCUMENT_NUMBERING_REPOSITORY,
  type DocumentNumberingRepositoryPort,
  type DocumentNumberPreviewResultDto,
} from './document-numbering.port';

@Injectable()
export class DocumentNumberingService {
  constructor(
    @Inject(DOCUMENT_NUMBERING_REPOSITORY)
    private readonly repo: DocumentNumberingRepositoryPort,
  ) {}

  async list(
    ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly DocumentNumberingPolicyDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listPolicies(scope);
    return { items };
  }

  async create(
    ctx: AuthenticatedRequestContext,
    input: CreateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.document_numbering.manage',
      requireMfa: true,
    });
    return this.repo.createPolicy(scope, input);
  }

  async update(
    ctx: AuthenticatedRequestContext,
    policyId: string,
    input: UpdateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.document_numbering.manage',
      requireMfa: true,
    });
    return this.repo.updatePolicy(scope, policyId, input);
  }

  async preview(
    ctx: AuthenticatedRequestContext,
    policyId: string,
    query: PreviewDocumentNumberQuery,
  ): Promise<DocumentNumberPreviewResultDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    return this.repo.previewPolicy(scope, policyId, query);
  }
}
