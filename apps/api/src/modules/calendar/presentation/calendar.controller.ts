import { Body, Controller, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  calendarQuerySchema,
  calendarAccountsQuerySchema,
  type CalendarAccountsQuery,
  calendarSaveSchema,
  calendarFinishSchema,
  type CalendarQuery,
  type CalendarSave,
  type CalendarFinish,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { CalendarService } from '../application/calendar.service';

@ApiTags('Calendar')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'operations/calendar', version: '1' })
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get()
  @RequirePermission('platform.company.read')
  @ApiOperation({
    summary: 'List calendar entries, current amounts and email reminder status',
    description:
      'Delivery status is tracked for each selected reminder. Missed means no delivery was claimed during the scheduled day in the company time zone. Captured means saved as a local test email.',
  })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(calendarQuerySchema)) query: CalendarQuery,
  ) {
    return this.calendar.list(ctx, query);
  }

  @Get('accounts')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Search eligible payable accounts and read the selected account balance',
  })
  accounts(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(calendarAccountsQuerySchema)) query: CalendarAccountsQuery,
  ) {
    return this.calendar.accounts(ctx, query);
  }

  @Get('version')
  @RequirePermission('platform.company.read')
  @ApiOperation({ summary: 'Read the Calendar payable balances revision' })
  version(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.calendar.version(ctx);
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('platform.company.read')
  @ApiOperation({
    summary:
      'Save a calendar item with optional email reminders 1, 2, 3 or 7 days before it is due',
  })
  save(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(calendarSaveSchema)) input: CalendarSave,
  ) {
    return this.calendar.save(ctx, input);
  }

  @Post('worker/claim')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({
    summary:
      'Lease a calendar email from 9 AM until midnight in the company time zone on its scheduled day',
    description:
      'Includes the company time zone, days-before setting, attempt number and lease expiry.',
  })
  claim(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Headers('x-calendar-worker-token') token: string | undefined,
  ) {
    return this.calendar.claim(ctx, token);
  }

  @Post('worker/finish')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Record the outcome of a leased calendar email' })
  finish(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Headers('x-calendar-worker-token') token: string | undefined,
    @Body(new ZodValidationPipe(calendarFinishSchema)) input: CalendarFinish,
  ) {
    return this.calendar.finish(ctx, token, input);
  }
}
