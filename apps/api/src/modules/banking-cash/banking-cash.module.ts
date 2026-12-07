import { Module } from '@nestjs/common';
import { CHEQUE_REPOSITORY, ChequeService } from './cheques/application/cheque.service';
import { PrismaChequeRepository } from './cheques/infrastructure/prisma-cheque.repository';
import { ChequeController } from './cheques/presentation/cheque.controller';

@Module({
  controllers: [ChequeController],
  providers: [ChequeService, { provide: CHEQUE_REPOSITORY, useClass: PrismaChequeRepository }],
})
export class BankingCashModule {}
