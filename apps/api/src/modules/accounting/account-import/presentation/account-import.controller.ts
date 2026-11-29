import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ImportAccountsCsvRequestSchema, type ImportAccountsCsvRequest } from '@erp/contracts';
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
import type { AccountImportConfirmResultDto } from '../application/account-import.port';
import { AccountImportService } from '../application/account-import.service';
import type { CoaCsvValidationReport } from '../domain/coa-csv-validator';

@ApiTags('Accounting — Chart of Accounts Import & Export')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/accounts', version: '1' })
export class AccountImportController {
  constructor(private readonly service: AccountImportService) {}

  @Post('import/validate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.account.import')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Dry-run validate a UTF-8 CSV Chart of Accounts file without making any database changes (MFA AAL2)',
  })
  async validateDryRun(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ImportAccountsCsvRequestSchema)) body: ImportAccountsCsvRequest,
  ): Promise<CoaCsvValidationReport> {
    return this.service.validateDryRun(ctx, body);
  }

  @Post('import/confirm')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.account.import')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Atomically import a validated UTF-8 CSV Chart of Accounts batch (rolls back completely on any error; MFA AAL2)',
  })
  async confirmImport(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ImportAccountsCsvRequestSchema)) body: ImportAccountsCsvRequest,
  ): Promise<AccountImportConfirmResultDto> {
    return this.service.confirmImport(ctx, body);
  }

  @Get('export')
  @RequirePermission('accounting.account.export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="chart-of-accounts.csv"')
  @ApiOperation({
    summary: 'Export company Chart of Accounts to spreadsheet-formula-safe UTF-8 CSV',
  })
  async exportCsv(@CurrentAuth() ctx: AuthenticatedRequestContext): Promise<string> {
    return this.service.exportCsv(ctx);
  }
}
