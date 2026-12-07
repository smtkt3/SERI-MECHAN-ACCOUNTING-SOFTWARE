import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UuidParamSchema,
  exceptionActionSchema,
  exceptionListQuerySchema,
  exceptionPolicyUpdateSchema,
  exceptionScanSchema,
  type ExceptionAction,
  type ExceptionListQuery,
  type ExceptionPolicyUpdate,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { OperationalExceptionService } from '../application/exception.service';

@ApiTags('Operational Exceptions')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'operations/exceptions', version: '1' })
export class OperationalExceptionsController {
  constructor(private readonly service: OperationalExceptionService) {}

  @Get()
  @RequirePermission('operations.exceptions.read')
  @ApiOperation({ summary: 'List the authorized exception register with accurate total counts' })
  page(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(exceptionListQuerySchema)) query: ExceptionListQuery,
  ) {
    return this.service.page(ctx, query);
  }

  @Get('summary')
  @RequirePermission('operations.exceptions.read')
  @ApiOperation({ summary: 'Summarize all exceptions and reminders visible in this company' })
  summary(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.summary(ctx);
  }

  @Get('export')
  @RequirePermission('operations.exceptions.export')
  @ApiOperation({ summary: 'Export all rows matching the authorized filtered register as CSV' })
  export(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(exceptionListQuerySchema)) query: ExceptionListQuery,
  ) {
    return this.service.export(ctx, query);
  }

  @Get('policy')
  @RequirePermission('operations.exceptions.read')
  @ApiOperation({ summary: 'Read current operational reminder and deadline settings' })
  policy(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.policy(ctx);
  }

  @Patch('policy')
  @RequirePermission('operations.exceptions.configure')
  @RequireMfa()
  @ApiOperation({ summary: 'Save a versioned operational policy with verified MFA' })
  updatePolicy(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(exceptionPolicyUpdateSchema)) input: ExceptionPolicyUpdate,
  ) {
    return this.service.policy(ctx, input);
  }

  @Post('scan')
  @RequirePermission('operations.exceptions.scan')
  @ApiOperation({ summary: 'Refresh a bounded page of server-authorized exception sources' })
  scan(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(exceptionScanSchema)) _input: Record<string, never>,
  ) {
    return this.service.scan(ctx);
  }

  @Get(':id')
  @RequirePermission('operations.exceptions.read')
  @ApiOperation({
    summary: 'Read a live-authorized case, eligible employees and immutable history',
  })
  detail(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ) {
    return this.service.detail(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('operations.exceptions.read')
  @ApiOperation({ summary: 'Apply a permission-gated, expected-version task action' })
  edit(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(exceptionActionSchema)) input: ExceptionAction,
  ) {
    return this.service.edit(ctx, id, input);
  }
}
