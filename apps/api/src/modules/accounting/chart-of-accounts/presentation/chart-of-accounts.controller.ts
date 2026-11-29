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
  AccountListQuerySchema,
  CreateAccountRequestSchema,
  DeactivateAccountRequestSchema,
  UpdateAccountRequestSchema,
  UuidParamSchema,
  type AccountDto,
  type AccountListQuery,
  type AccountTreeNodeDto,
  type CreateAccountRequest,
  type DeactivateAccountRequest,
  type OffsetPaginatedResult,
  type UpdateAccountRequest,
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
import { ChartOfAccountsService } from '../application/chart-of-accounts.service';

@ApiTags('Accounting — Chart of Accounts')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/accounts', version: '1' })
export class ChartOfAccountsController {
  constructor(private readonly service: ChartOfAccountsService) {}

  @Get()
  @RequirePermission('accounting.account.read')
  @ApiOperation({
    summary: 'List legal company Chart of Accounts entries with filtering and pagination',
  })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(AccountListQuerySchema)) query: AccountListQuery,
  ): Promise<OffsetPaginatedResult<AccountDto>> {
    return this.service.list(ctx, query);
  }

  @Get('tree')
  @RequirePermission('accounting.account.read')
  @ApiOperation({
    summary: 'Retrieve hierarchical Chart of Accounts tree via recursive SQL traversal',
  })
  async getTree(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly AccountTreeNodeDto[] }> {
    return this.service.getTree(ctx);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.account.create')
  @RequireMinScope('company')
  @ApiOperation({
    summary: 'Create a Chart of Accounts group or posting account within the legal company',
  })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateAccountRequestSchema)) body: CreateAccountRequest,
  ): Promise<AccountDto> {
    return this.service.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('accounting.account.update')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Update account attributes or reparent within hierarchy (concurrency-safe cycle & depth protection; MFA AAL2)',
  })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateAccountRequestSchema)) body: UpdateAccountRequest,
  ): Promise<AccountDto> {
    return this.service.update(ctx, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.account.deactivate')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Deactivate or archive an account through controlled lifecycle (never hard-deleted; MFA AAL2)',
  })
  async deactivate(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(DeactivateAccountRequestSchema)) body: DeactivateAccountRequest,
  ): Promise<AccountDto> {
    return this.service.deactivate(ctx, id, body);
  }
}
