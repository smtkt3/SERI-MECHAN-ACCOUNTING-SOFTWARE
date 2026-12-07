import { Module } from '@nestjs/common';
import { EXCEPTION_REPOSITORY } from './application/exception.port';
import { OperationalExceptionService } from './application/exception.service';
import { PostgresExceptionRepository } from './infrastructure/postgres-exception.repository';
import { OperationalExceptionsController } from './presentation/exceptions.controller';

@Module({
  controllers: [OperationalExceptionsController],
  providers: [
    OperationalExceptionService,
    { provide: EXCEPTION_REPOSITORY, useClass: PostgresExceptionRepository },
  ],
})
export class OperationalExceptionsModule {}
