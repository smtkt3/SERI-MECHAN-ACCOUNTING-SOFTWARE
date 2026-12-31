import { Module, type DynamicModule } from '@nestjs/common';
import { StaffChatModule } from './modules/staff-chat/staff-chat.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { ExpensesModule } from './modules/expenses/expenses.module';
import { ControlsModule } from './modules/business-controls/controls.module';
import { PayrollModule } from './modules/payroll-hr/payroll.module';
import type { AppEnvConfig } from '@erp/config';
import { createPinoLoggerOptions } from '@erp/observability';
import { LoggerModule } from 'nestjs-pino';
import { ApiConfigModule } from './config/api-config.module';
import { ApiConfigService } from './config/api-config.service';
import { CoreModule } from './core/core.module';
import { AccountingModule } from './modules/accounting/accounting.module';
import { AuditModule } from './modules/audit/audit.module';
import { BankingCashModule } from './modules/banking-cash/banking-cash.module';
import { HealthModule } from './modules/health/health.module';
import { IdentityModule } from './modules/identity/identity.module';
import { PlatformModule } from './modules/platform/platform.module';
import { TicketingModule } from './modules/ticketing/ticketing.module';
import { FixedAssetsModule } from './modules/fixed-assets/fixed-assets.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { OperationalExceptionsModule } from './modules/operations-exceptions/operations-exceptions.module';

@Module({})
export class AppModule {
  static register(prevalidatedEnv?: AppEnvConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ApiConfigModule.forRoot(prevalidatedEnv),
        LoggerModule.forRootAsync({
          inject: [ApiConfigService],
          useFactory: (config: ApiConfigService) => ({
            pinoHttp: {
              ...createPinoLoggerOptions({
                serviceName: config.otelServiceName,
                environment: config.nodeEnv,
                level: config.raw.LOG_LEVEL,
                pretty: config.raw.LOG_PRETTY,
              }),
              // Request ID generation is unified at the Fastify adapter level (`genReqId`),
              // so `req.id`, `x-correlation-id`, and ALS `correlationId` always match (MED-05).
              autoLogging: config.nodeEnv !== 'test',
            },
          }),
        }),
        CoreModule,
        HealthModule,
        PlatformModule,
        IdentityModule,
        AuditModule,
        AccountingModule,
        BankingCashModule,
        TicketingModule,
        FixedAssetsModule,
        IntegrationsModule,
        OperationalExceptionsModule,
        CalendarModule,
        ExpensesModule,
        ControlsModule,
        StaffChatModule,
        PayrollModule,
      ],
    };
  }
}
