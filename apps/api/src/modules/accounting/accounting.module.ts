import { Module } from '@nestjs/common';
import { ACCOUNT_IMPORT_REPOSITORY } from './account-import/application/account-import.port';
import { AccountImportService } from './account-import/application/account-import.service';
import { PrismaAccountImportRepository } from './account-import/infrastructure/prisma-account-import.repository';
import { AccountImportController } from './account-import/presentation/account-import.controller';
import { ACCOUNT_TEMPLATE_REPOSITORY } from './account-templates/application/account-template.port';
import { AccountTemplatesService } from './account-templates/application/account-templates.service';
import { PrismaAccountTemplateRepository } from './account-templates/infrastructure/prisma-account-template.repository';
import { AccountTemplatesController } from './account-templates/presentation/account-templates.controller';
import { AccountingPeriodsService } from './accounting-periods/application/accounting-periods.service';
import { AccountingPeriodsController } from './accounting-periods/presentation/accounting-periods.controller';
import { CLOSE_REVIEW_REPOSITORY } from './close-review/application/close-review.port';
import { CloseReviewService } from './close-review/application/close-review.service';
import { PrismaCloseReviewRepository } from './close-review/infrastructure/prisma-close-review.repository';
import { CloseReviewController } from './close-review/presentation/close-review.controller';
import {
  BANK_REVIEW_REPOSITORY,
  BankReviewService,
} from './bank-reconciliation/application/bank-review.service';
import { PrismaBankReviewRepository } from './bank-reconciliation/infrastructure/prisma-bank-review.repository';
import { BankReviewController } from './bank-reconciliation/presentation/bank-review.controller';
import { CHART_OF_ACCOUNTS_REPOSITORY } from './chart-of-accounts/application/chart-of-accounts.port';
import { ChartOfAccountsService } from './chart-of-accounts/application/chart-of-accounts.service';
import { PrismaChartOfAccountsRepository } from './chart-of-accounts/infrastructure/prisma-chart-of-accounts.repository';
import { ChartOfAccountsController } from './chart-of-accounts/presentation/chart-of-accounts.controller';
import { CONTROL_ACCOUNTS_REPOSITORY } from './control-accounts/application/control-accounts.port';
import { ControlAccountsService } from './control-accounts/application/control-accounts.service';
import { PrismaControlAccountsRepository } from './control-accounts/infrastructure/prisma-control-accounts.repository';
import { ControlAccountsController } from './control-accounts/presentation/control-accounts.controller';
import { CurrenciesService } from './currencies/application/currencies.service';
import { CURRENCY_REPOSITORY } from './currencies/application/currency.port';
import { PrismaCurrencyRepository } from './currencies/infrastructure/prisma-currency.repository';
import { CurrenciesController } from './currencies/presentation/currencies.controller';
import { DOCUMENT_NUMBERING_REPOSITORY } from './document-numbering/application/document-numbering.port';
import { DocumentNumberingService } from './document-numbering/application/document-numbering.service';
import { PrismaDocumentNumberingRepository } from './document-numbering/infrastructure/prisma-document-numbering.repository';
import { DocumentNumberingController } from './document-numbering/presentation/document-numbering.controller';
import { EXCHANGE_RATE_REPOSITORY } from './exchange-rates/application/exchange-rate.port';
import { ExchangeRatesService } from './exchange-rates/application/exchange-rates.service';
import { PrismaExchangeRateRepository } from './exchange-rates/infrastructure/prisma-exchange-rate.repository';
import { ExchangeRatesController } from './exchange-rates/presentation/exchange-rates.controller';
import { FINANCIAL_CONFIGURATION_REPOSITORY } from './financial-configuration/application/financial-configuration.port';
import { FinancialConfigurationService } from './financial-configuration/application/financial-configuration.service';
import { PrismaFinancialConfigurationRepository } from './financial-configuration/infrastructure/prisma-financial-configuration.repository';
import { FinancialConfigurationController } from './financial-configuration/presentation/financial-configuration.controller';
import { FINANCIAL_DIMENSIONS_REPOSITORY } from './financial-dimensions/application/financial-dimensions.port';
import { FinancialDimensionsService } from './financial-dimensions/application/financial-dimensions.service';
import { PrismaFinancialDimensionsRepository } from './financial-dimensions/infrastructure/prisma-financial-dimensions.repository';
import { FinancialDimensionsController } from './financial-dimensions/presentation/financial-dimensions.controller';
import { FinancialYearsService } from './financial-years/application/financial-years.service';
import { FISCAL_CALENDAR_REPOSITORY } from './financial-years/application/fiscal-calendar.port';
import { PrismaFiscalCalendarRepository } from './financial-years/infrastructure/prisma-fiscal-calendar.repository';
import { FinancialYearsController } from './financial-years/presentation/financial-years.controller';
import { POSTING_CONFIGURATION_REPOSITORY } from './posting-configuration/application/posting-configuration.port';
import { PostingConfigurationService } from './posting-configuration/application/posting-configuration.service';
import { PrismaPostingConfigurationRepository } from './posting-configuration/infrastructure/prisma-posting-configuration.repository';
import { PostingConfigurationController } from './posting-configuration/presentation/posting-configuration.controller';
import { JOURNAL_POSTING_REPOSITORY } from './journal-posting/application/journal-posting.port';
import { JournalPostingService } from './journal-posting/application/journal-posting.service';
import { PrismaJournalPostingRepository } from './journal-posting/infrastructure/prisma-journal-posting.repository';
import { GENERAL_LEDGER_REPOSITORY } from './general-ledger/application/general-ledger.port';
import { GeneralLedgerService } from './general-ledger/application/general-ledger.service';
import { PrismaGeneralLedgerRepository } from './general-ledger/infrastructure/prisma-general-ledger.repository';
import { GeneralLedgerController } from './general-ledger/presentation/general-ledger.controller';
import { JOURNAL_WORKFLOW_REPOSITORY } from './journal-workflow/application/journal-workflow.port';
import { JournalWorkflowService } from './journal-workflow/application/journal-workflow.service';
import { PrismaJournalWorkflowRepository } from './journal-workflow/infrastructure/prisma-journal-workflow.repository';
import { JournalWorkflowController } from './journal-workflow/presentation/journal-workflow.controller';
import {
  PAYMENT_APPROVAL_REPOSITORY,
  PaymentApprovalService,
} from './payment-approvals/application/payment-approval.service';
import { PaymentApprovalRepository } from './payment-approvals/infrastructure/payment-approval.repository';
import { PaymentApprovalController } from './payment-approvals/presentation/payment-approval.controller';
import { ServiceVoucherController } from './payment-approvals/presentation/service-voucher.controller';
import { FinancialConfigAuditWriter } from './shared/infrastructure/financial-config-audit.writer';

@Module({
  controllers: [
    FinancialConfigurationController,
    FinancialYearsController,
    AccountingPeriodsController,
    CloseReviewController,
    BankReviewController,
    CurrenciesController,
    ExchangeRatesController,
    AccountImportController,
    ChartOfAccountsController,
    AccountTemplatesController,
    ControlAccountsController,
    PostingConfigurationController,
    DocumentNumberingController,
    FinancialDimensionsController,
    JournalWorkflowController,
    PaymentApprovalController,
    ServiceVoucherController,
    GeneralLedgerController,
  ],
  providers: [
    PaymentApprovalService,
    { provide: PAYMENT_APPROVAL_REPOSITORY, useClass: PaymentApprovalRepository },
    FinancialConfigAuditWriter,
    JournalPostingService,
    { provide: JOURNAL_POSTING_REPOSITORY, useClass: PrismaJournalPostingRepository },
    JournalWorkflowService,
    { provide: JOURNAL_WORKFLOW_REPOSITORY, useClass: PrismaJournalWorkflowRepository },
    GeneralLedgerService,
    { provide: GENERAL_LEDGER_REPOSITORY, useClass: PrismaGeneralLedgerRepository },
    FinancialConfigurationService,
    FinancialYearsService,
    AccountingPeriodsService,
    CloseReviewService,
    { provide: CLOSE_REVIEW_REPOSITORY, useClass: PrismaCloseReviewRepository },
    BankReviewService,
    { provide: BANK_REVIEW_REPOSITORY, useClass: PrismaBankReviewRepository },
    CurrenciesService,
    ExchangeRatesService,
    ChartOfAccountsService,
    AccountTemplatesService,
    AccountImportService,
    ControlAccountsService,
    PostingConfigurationService,
    DocumentNumberingService,
    FinancialDimensionsService,
    {
      provide: FINANCIAL_CONFIGURATION_REPOSITORY,
      useClass: PrismaFinancialConfigurationRepository,
    },
    {
      provide: FISCAL_CALENDAR_REPOSITORY,
      useClass: PrismaFiscalCalendarRepository,
    },
    {
      provide: CURRENCY_REPOSITORY,
      useClass: PrismaCurrencyRepository,
    },
    {
      provide: EXCHANGE_RATE_REPOSITORY,
      useClass: PrismaExchangeRateRepository,
    },
    {
      provide: CHART_OF_ACCOUNTS_REPOSITORY,
      useClass: PrismaChartOfAccountsRepository,
    },
    {
      provide: ACCOUNT_TEMPLATE_REPOSITORY,
      useClass: PrismaAccountTemplateRepository,
    },
    {
      provide: ACCOUNT_IMPORT_REPOSITORY,
      useClass: PrismaAccountImportRepository,
    },
    {
      provide: CONTROL_ACCOUNTS_REPOSITORY,
      useClass: PrismaControlAccountsRepository,
    },
    {
      provide: POSTING_CONFIGURATION_REPOSITORY,
      useClass: PrismaPostingConfigurationRepository,
    },
    {
      provide: DOCUMENT_NUMBERING_REPOSITORY,
      useClass: PrismaDocumentNumberingRepository,
    },
    {
      provide: FINANCIAL_DIMENSIONS_REPOSITORY,
      useClass: PrismaFinancialDimensionsRepository,
    },
  ],
  exports: [
    FinancialConfigurationService,
    ChartOfAccountsService,
    ExchangeRatesService,
    JournalPostingService,
  ],
})
export class AccountingModule {}
