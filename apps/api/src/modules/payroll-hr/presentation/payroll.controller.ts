import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  payrollEmployeeSchema,
  payrollAdvanceSchema,
  payrollAdvanceReleaseSchema,
  payrollAttendanceSchema,
  payrollPathSchema,
  payrollPolicyApprovalSchema,
  payrollPolicySchema,
  payrollRunReviewSchema,
  payrollReviewSchema,
  payrollRunInputSchema,
  payrollSettlementSchema,
  payrollViewSchema,
} from '@erp/contracts';
import type { z } from 'zod';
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
import { PayrollService } from '../application/payroll.service';

const idPipe = new ZodValidationPipe(payrollPathSchema);

@ApiTags('Payroll')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'business/payroll', version: '1' })
export class PayrollController {
  constructor(private readonly payroll: PayrollService) {}

  @Get()
  @RequirePermission('platform.company.read')
  @ApiOperation({
    summary: 'Read the company payroll workspace permitted for the current staff role',
  })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(payrollViewSchema)) input: z.infer<typeof payrollViewSchema>,
  ) {
    return this.payroll.execute(ctx, 'read', null, input);
  }

  @Get('runs/:id')
  @RequirePermission('platform.company.read')
  @ApiOperation({
    summary: 'Review a payroll run, its ledger links and authorised employee detail',
  })
  detail(@CurrentAuth() ctx: AuthenticatedRequestContext, @Param(idPipe) { id }: { id: string }) {
    return this.payroll.execute(ctx, 'detail', id, {});
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermission('payroll.run.prepare')
  @RequireMfa()
  @ApiOperation({ summary: 'Calculate a payroll preview without posting or reserving a run' })
  preview(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(payrollRunInputSchema))
    input: z.infer<typeof payrollRunInputSchema>,
  ) {
    return this.payroll.execute(ctx, 'preview', null, input);
  }

  @Post('attendance')
  @HttpCode(200)
  @RequirePermission('payroll.run.prepare')
  @RequireMfa()
  @ApiOperation({ summary: 'Record monthly leave and overtime before payroll submission' })
  attendance(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(payrollAttendanceSchema))
    input: z.infer<typeof payrollAttendanceSchema>,
  ) {
    return this.payroll.execute(ctx, 'attendance', null, input);
  }

  @Post('advances')
  @HttpCode(200)
  @RequirePermission('payroll.run.prepare')
  @RequireMfa()
  @ApiOperation({
    summary: 'Request an employee advance, early repayment or new recovery schedule',
  })
  advance(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(payrollAdvanceSchema)) input: z.infer<typeof payrollAdvanceSchema>,
  ) {
    return this.payroll.execute(ctx, 'advance', null, input);
  }

  @Post('advances/:id/review')
  @HttpCode(200)
  @RequirePermission('payroll.run.approve')
  @RequireMfa()
  @ApiOperation({ summary: 'Independently approve or reject an advance request' })
  advanceReview(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
    @Body(new ZodValidationPipe(payrollReviewSchema)) input: z.infer<typeof payrollReviewSchema>,
  ) {
    return this.payroll.execute(ctx, 'advance-review', id, input);
  }

  @Post('advances/:id/release')
  @HttpCode(200)
  @RequirePermission('payroll.run.release')
  @RequireMfa()
  @ApiOperation({
    summary: 'Record confirmed cash or bank movement against an approved employee advance',
  })
  advanceRelease(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
    @Body(new ZodValidationPipe(payrollAdvanceReleaseSchema))
    input: z.infer<typeof payrollAdvanceReleaseSchema>,
  ) {
    return this.payroll.execute(ctx, 'advance-release', id, input);
  }

  @Post('employees')
  @HttpCode(200)
  @RequirePermission('payroll.run.prepare')
  @RequireMfa()
  @ApiOperation({ summary: 'Save an effective-dated employee payroll profile' })
  employee(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(payrollEmployeeSchema))
    input: z.infer<typeof payrollEmployeeSchema>,
  ) {
    return this.payroll.execute(ctx, 'employee', null, input);
  }

  @Post('settings')
  @HttpCode(200)
  @RequirePermission('payroll.run.prepare')
  @RequireMfa()
  @ApiOperation({ summary: 'Draft company payroll mappings and applicable country rules' })
  settings(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(payrollPolicySchema)) input: z.infer<typeof payrollPolicySchema>,
  ) {
    return this.payroll.execute(ctx, 'policy', null, input);
  }

  @Post('settings/approve')
  @HttpCode(200)
  @RequirePermission('payroll.run.approve')
  @RequireMfa()
  @ApiOperation({ summary: 'Approve a version of the statutory policy with professional evidence' })
  approvePolicy(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(payrollPolicyApprovalSchema))
    input: z.infer<typeof payrollPolicyApprovalSchema>,
  ) {
    return this.payroll.execute(ctx, 'policy-approve', null, input);
  }

  @Post('runs')
  @HttpCode(200)
  @RequirePermission('payroll.run.prepare')
  @RequireMfa()
  @ApiOperation({ summary: 'Calculate a monthly batch and submit its evidence for review' })
  submit(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(payrollRunInputSchema))
    input: z.infer<typeof payrollRunInputSchema>,
  ) {
    return this.payroll.execute(ctx, 'submit', null, input);
  }

  @Post('runs/:id/review')
  @HttpCode(200)
  @RequirePermission('payroll.run.approve')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Approve and post payroll, refer for one independent review, confirm, return or reject',
  })
  review(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
    @Body(new ZodValidationPipe(payrollRunReviewSchema))
    input: z.infer<typeof payrollRunReviewSchema>,
  ) {
    return this.payroll.execute(ctx, 'review', id, input);
  }

  @Post('runs/:id/release')
  @HttpCode(200)
  @RequirePermission('payroll.run.release')
  @RequireMfa()
  @ApiOperation({ summary: 'Record an exact bank settlement against a posted payroll liability' })
  release(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
    @Body(new ZodValidationPipe(payrollSettlementSchema))
    input: z.infer<typeof payrollSettlementSchema>,
  ) {
    return this.payroll.execute(ctx, 'release', id, input);
  }
}
