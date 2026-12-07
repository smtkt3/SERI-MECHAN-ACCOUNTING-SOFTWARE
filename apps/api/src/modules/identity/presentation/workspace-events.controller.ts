import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UuidParamSchema,
  workspaceEventFieldsSchema,
  workspaceEventQuerySchema,
  workspaceEventUpdateSchema,
  type WorkspaceEventFields,
  type WorkspaceEventQuery,
  type WorkspaceEventUpdate,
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
import { WorkspaceEventService } from '../application/workspace-event.service';

@ApiTags('Workspace Events')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'workspace-events', version: '1' })
export class WorkspaceEventsController {
  constructor(private readonly service: WorkspaceEventService) {}

  @Get()
  @RequirePermission('identity.permission.read')
  @ApiOperation({ summary: 'List company workspace events and display labels' })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(workspaceEventQuerySchema)) query: WorkspaceEventQuery,
  ) {
    return this.service.list(ctx, query);
  }

  @Post()
  @RequirePermission('identity.role.assign')
  @RequireMfa()
  @ApiOperation({ summary: 'Create an audited workspace event label without granting access' })
  create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(workspaceEventFieldsSchema)) input: WorkspaceEventFields,
  ) {
    return this.service.create(ctx, input);
  }

  @Patch(':id')
  @RequirePermission('identity.role.assign')
  @RequireMfa()
  @ApiOperation({ summary: 'Update a versioned workspace event label without granting access' })
  update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(workspaceEventUpdateSchema)) input: WorkspaceEventUpdate,
  ) {
    return this.service.update(ctx, id, input);
  }
}
