import { Inject, Injectable } from '@nestjs/common';
import type { ImportAccountsCsvRequest } from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import type { CoaCsvValidationReport } from '../domain/coa-csv-validator';
import {
  ACCOUNT_IMPORT_REPOSITORY,
  type AccountImportConfirmResultDto,
  type AccountImportRepositoryPort,
} from './account-import.port';

@Injectable()
export class AccountImportService {
  constructor(
    @Inject(ACCOUNT_IMPORT_REPOSITORY)
    private readonly repo: AccountImportRepositoryPort,
  ) {}

  async validateDryRun(
    ctx: AuthenticatedRequestContext,
    input: ImportAccountsCsvRequest,
  ): Promise<CoaCsvValidationReport> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.import',
      requireMfa: true,
    });
    return this.repo.validateImportDryRun(scope, input);
  }

  async confirmImport(
    ctx: AuthenticatedRequestContext,
    input: ImportAccountsCsvRequest,
  ): Promise<AccountImportConfirmResultDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.import',
      requireMfa: true,
    });
    return this.repo.confirmImportAtomic(scope, input);
  }

  async exportCsv(ctx: AuthenticatedRequestContext): Promise<string> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.account.export',
    });
    return this.repo.exportAccountsCsv(scope);
  }
}
