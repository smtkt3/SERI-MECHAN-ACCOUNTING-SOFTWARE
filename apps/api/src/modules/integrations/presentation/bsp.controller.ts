import { Body, Controller, Get, Patch, Post, Param, ParseUUIDPipe, Header } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import {
  bspConfigCommand,
  bspUpload,
  bspReview,
  bspAttempt,
  bspDelivery,
  bspFinish,
  bspLease,
  bspPollEnd,
} from '@erp/contracts';
import {
  RequireMinScope,
  RequireMfa,
  RequirePermission,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { BspEvidence } from '../application/bsp.port';
@ApiTags('BSP evidence')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'integrations/bsp', version: '1' })
export class BspController {
  constructor(private readonly service: BspEvidence) {}
  @Get('')
  @ApiOperation({ summary: 'BSP evidence overview' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  overview(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.overview(ctx);
  }
  @Get('settings')
  @ApiOperation({ summary: 'BSP evidence settings' })
  @RequirePermission('platform.company.update')
  @Header('Cache-Control', 'no-store')
  settings(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.overview(ctx);
  }
  @Patch('settings')
  @ApiOperation({ summary: 'BSP evidence settings' })
  @RequirePermission('platform.company.update')
  @RequireMfa()
  @Header('Cache-Control', 'no-store')
  configure(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspConfigCommand)) body: ReturnType<typeof bspConfigCommand.parse>,
  ) {
    return this.service.configure(ctx, body);
  }
  @Post('retry')
  @ApiOperation({ summary: 'BSP evidence retry' })
  @RequirePermission('airlines.bsp.reconcile')
  @RequireMfa()
  @Header('Cache-Control', 'no-store')
  retry(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.retry(ctx);
  }
  @Post('manual')
  @ApiOperation({ summary: 'BSP evidence manual' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  intake(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspUpload)) body: ReturnType<typeof bspUpload.parse>,
  ) {
    return this.service.intake(ctx, body, 'manual');
  }
  @Get('revisions/:id')
  @ApiOperation({ summary: 'BSP evidence revisions/:id' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  detail(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.detail(ctx, id);
  }
  @Get('revisions/:id/raw')
  @ApiOperation({ summary: 'BSP evidence revisions/:id/raw' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  raw(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.service.raw(ctx, id);
  }
  @Post('review')
  @ApiOperation({ summary: 'BSP evidence review' })
  @RequirePermission('airlines.bsp.approve')
  @RequireMfa()
  @Header('Cache-Control', 'no-store')
  review(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspReview)) body: ReturnType<typeof bspReview.parse>,
  ) {
    return this.service.review(ctx, body);
  }
  @Post('worker/claim')
  @ApiOperation({ summary: 'Acquire a due company receiver lease' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  claim(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.claim(ctx);
  }
  @Post('worker/renew')
  @ApiOperation({ summary: 'Renew the current receiver lease' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  renew(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspLease)) body: ReturnType<typeof bspLease.parse>,
  ) {
    return this.service.renew(ctx, body);
  }
  @Post('worker/end-poll')
  @ApiOperation({ summary: 'Complete the current poll' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  endPoll(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspPollEnd)) body: ReturnType<typeof bspPollEnd.parse>,
  ) {
    return this.service.endPoll(ctx, body);
  }
  @Get('worker/control')
  @ApiOperation({ summary: 'BSP evidence worker/control' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  control(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.control(ctx);
  }
  @Get('worker/work')
  @ApiOperation({ summary: 'BSP evidence worker/work' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  work(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.work(ctx);
  }
  @Post('worker/attempt')
  @ApiOperation({ summary: 'BSP evidence worker/attempt' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  observe(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspAttempt)) body: ReturnType<typeof bspAttempt.parse>,
  ) {
    return this.service.observe(ctx, body);
  }
  @Post('worker/delivery')
  @ApiOperation({ summary: 'BSP evidence worker/delivery' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  delivery(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspDelivery)) body: ReturnType<typeof bspDelivery.parse>,
  ) {
    return this.service.intake(ctx, body, 'sftp');
  }
  @Post('worker/finish')
  @ApiOperation({ summary: 'BSP evidence worker/finish' })
  @RequirePermission('airlines.bsp.reconcile')
  @Header('Cache-Control', 'no-store')
  finish(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(bspFinish)) body: ReturnType<typeof bspFinish.parse>,
  ) {
    return this.service.finish(ctx, body);
  }
}
