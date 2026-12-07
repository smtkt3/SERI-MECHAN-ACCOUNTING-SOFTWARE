import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  sabreDraftSchema,
  sabreEnsDeliverySchema,
  sabreLinkSchema,
  sabreListQuerySchema,
  sabreLookupSchema,
  sabreObservationIdSchema,
  type SabreDraftCommand,
  type SabreEnsDelivery,
  type SabreListQuery,
  type SabreLookup,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { SabreImportService } from '../application/sabre.service';
import { SabreEnsService } from '../application/sabre-ens.service';

const idPipe = new ZodValidationPipe(sabreObservationIdSchema);

@ApiTags('Travel — Sabre imports and diagnostics')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'travel/ticketing/sabre', version: '1' })
export class SabreImportController {
  constructor(
    private readonly service: SabreImportService,
    private readonly ens: SabreEnsService,
  ) {}

  @Post('ens/notify')
  @HttpCode(202)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Durably accept an authenticated Sabre ENS PNR change notification' })
  notify(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(sabreEnsDeliverySchema)) event: SabreEnsDelivery,
  ) {
    return this.ens.enqueue(ctx, event);
  }

  @Post('ens/process')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Verify the next due Sabre ENS booking through Sabre getBooking' })
  process(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.ens.process(ctx);
  }

  @Get('ens/status')
  @RequirePermission('travel.ticketing.read')
  @ApiOperation({ summary: 'Read the company Sabre receipt review queue and notification status' })
  ensStatus(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.ens.status(ctx);
  }

  @Post('search')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.read')
  @ApiOperation({ summary: 'Find scoped observations and current service capability evidence' })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(sabreListQuerySchema)) query: SabreListQuery,
  ) {
    return this.service.list(ctx, query);
  }

  @Get('configuration')
  @RequirePermission('travel.ticketing.read')
  @ApiOperation({ summary: 'Read the environment of the Sabre connection available in this scope' })
  configuration(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.configuration(ctx);
  }

  @Post('retrieve')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Retrieve a known Sabre reference without mutating Sabre' })
  retrieve(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(sabreLookupSchema)) request: SabreLookup,
  ) {
    return this.service.retrieve(ctx, request);
  }

  @Get(':id')
  @RequirePermission('travel.ticketing.read')
  @ApiOperation({ summary: 'Review a saved Sabre observation and possible existing sales' })
  review(@CurrentAuth() ctx: AuthenticatedRequestContext, @Param(idPipe) { id }: { id: string }) {
    return this.service.review(ctx, id);
  }

  @Get(':id/diagnostic')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Read the redacted upstream Sabre response for this observation' })
  diagnostic(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
  ) {
    return this.service.diagnostic(ctx, id);
  }

  @Post(':id/draft')
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({
    summary: 'Create or reconcile a reviewed ticket sale draft from a Sabre observation',
  })
  create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
    @Body(new ZodValidationPipe(sabreDraftSchema)) input: SabreDraftCommand,
  ) {
    return this.service.create(ctx, id, input);
  }

  @Post(':id/link')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Link a reviewed original issuance to a matching existing sale' })
  link(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
    @Body(new ZodValidationPipe(sabreLinkSchema)) { documentId }: { documentId: string },
  ) {
    return this.service.link(ctx, id, documentId);
  }
}
