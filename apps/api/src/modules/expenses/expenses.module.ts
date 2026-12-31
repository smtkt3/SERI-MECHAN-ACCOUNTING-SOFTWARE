import { Module } from '@nestjs/common';
import { EXPENSES, ExpenseService } from './application/expense.service';
import { ExpenseRepository } from './infrastructure/expense.repository';
import { ExpenseController } from './presentation/expense.controller';

@Module({
  controllers: [ExpenseController],
  providers: [ExpenseService, { provide: EXPENSES, useClass: ExpenseRepository }],
})
export class ExpensesModule {}
