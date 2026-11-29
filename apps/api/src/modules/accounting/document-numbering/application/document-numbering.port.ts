import type {
  CreateDocumentNumberingPolicyRequest,
  DocumentNumberingPolicyDto,
  PreviewDocumentNumberQuery,
  UpdateDocumentNumberingPolicyRequest,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const DOCUMENT_NUMBERING_REPOSITORY = Symbol('DOCUMENT_NUMBERING_REPOSITORY');

export interface DocumentNumberPreviewResultDto {
  readonly policyId: string;
  readonly documentType: string;
  readonly previewNumber: string;
  readonly sequenceConsumed: false;
  readonly policyVersion: number;
}

export interface DocumentNumberingRepositoryPort {
  listPolicies(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly DocumentNumberingPolicyDto[]>;
  createPolicy(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto>;
  updatePolicy(
    ctx: ResolvedCompanyAccountingContext,
    policyId: string,
    input: UpdateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto>;
  previewPolicy(
    ctx: ResolvedCompanyAccountingContext,
    policyId: string,
    query: PreviewDocumentNumberQuery,
  ): Promise<DocumentNumberPreviewResultDto>;
}
