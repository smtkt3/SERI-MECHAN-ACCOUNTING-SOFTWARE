import { Module } from '@nestjs/common';
import { PAYROLL_REPOSITORY, PayrollService } from './application/payroll.service';
import { PrismaPayroll } from './infrastructure/prisma-payroll';
import { PayrollController } from './presentation/payroll.controller';

@Module({
  controllers: [PayrollController],
  providers: [PayrollService, { provide: PAYROLL_REPOSITORY, useClass: PrismaPayroll }],
})
export class PayrollModule {}
