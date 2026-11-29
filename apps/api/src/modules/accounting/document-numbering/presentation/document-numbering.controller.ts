import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateDocumentNumberingPolicyRequestSchema,
  PreviewDocumentNumberQuerySchema,
  UpdateDocumentNumberingPolicyRequestSchema,
  UuidParamSchema,
  type CreateDocumentNumberingPolicyRequest,
  type DocumentNumberingPolicyDto,
  type PreviewDocumentNumberQuery,
  type UpdateDocumentNumberingPolicyRequest,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../../common/pipes/zod-validation.pipe';
import {
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../../core/tenancy/authenticated-context';
import type { DocumentNumberPreviewResultDto } from '../application/document-numbering.port';
import { DocumentNumberingService } from '../application/document-numbering.service';

@ApiTags('Accounting — Document Numbering Configuration')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/document-numbering', version: '1' })
export class DocumentNumberingController {
  constructor(private readonly service: DocumentNumberingService) {}

  @Get()
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({ summary: 'List company business document numbering format policies' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly DocumentNumberingPolicyDto[] }> {
    return this.service.list(ctx);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.document_numbering.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({ summary: 'Create a configurable document numbering policy (MFA AAL2)' })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateDocumentNumberingPolicyRequestSchema))
    body: CreateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto> {
    return this.service.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('accounting.document_numbering.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Update a document numbering policy with optimistic concurrency version check (MFA AAL2)',
  })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateDocumentNumberingPolicyRequestSchema))
    body: UpdateDocumentNumberingPolicyRequest,
  ): Promise<DocumentNumberingPolicyDto> {
    return this.service.update(ctx, id, body);
  }

  @Get(':id/preview')
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({
    summary:
      'Generate a non-consuming sample document number preview (NEVER consumes any sequence counter)',
  })
  async preview(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Query(new ZodValidationPipe(PreviewDocumentNumberQuerySchema))
    query: PreviewDocumentNumberQuery,
  ): Promise<DocumentNumberPreviewResultDto> {
    return this.service.preview(ctx, id, query);
  }
}
