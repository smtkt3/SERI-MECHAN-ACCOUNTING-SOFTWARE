import type { ImportAccountsCsvRequest } from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import type { CoaCsvValidationReport } from '../domain/coa-csv-validator';

export const ACCOUNT_IMPORT_REPOSITORY = Symbol('ACCOUNT_IMPORT_REPOSITORY');

export interface AccountImportConfirmResultDto {
  readonly importedCount: number;
  readonly importedCodes: readonly string[];
  readonly auditEventId: string;
}

export interface AccountImportRepositoryPort {
  validateImportDryRun(
    ctx: ResolvedCompanyAccountingContext,
    input: ImportAccountsCsvRequest,
  ): Promise<CoaCsvValidationReport>;
  confirmImportAtomic(
    ctx: ResolvedCompanyAccountingContext,
    input: ImportAccountsCsvRequest,
  ): Promise<AccountImportConfirmResultDto>;
  exportAccountsCsv(ctx: ResolvedCompanyAccountingContext): Promise<string>;
}
