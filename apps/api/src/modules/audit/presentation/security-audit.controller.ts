import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SecurityAuditQuerySchema,
  type OffsetPaginatedResult,
  type SecurityAuditEventDto,
  type SecurityAuditQuery,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { SecurityAuditQueryService } from '../application/security-audit-query.service';

@ApiTags('Security Audit Events')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'security-audit-events', version: '1' })
export class SecurityAuditController {
  constructor(private readonly auditService: SecurityAuditQueryService) {}

  @Get()
  @RequirePermission('security.audit.read')
  @RequireMinScope('company')
  @ApiOperation({
    summary:
      'List append-only security audit events strictly within authorised tenant/company scope',
  })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(SecurityAuditQuerySchema)) query: SecurityAuditQuery,
  ): Promise<OffsetPaginatedResult<SecurityAuditEventDto>> {
    return this.auditService.listSecurityEvents(ctx, query);
  }
}
