import { Module } from '@nestjs/common';
import { SABRE_PROVIDER } from './application/sabre.port';
import { SabreImportService } from './application/sabre.service';
import { SabreEnsService } from './application/sabre-ens.service';
import { SabreIurService } from './application/sabre-iur.service';
import { SabreIurController } from './presentation/sabre-iur.controller';
import { TICKET_REPOSITORY } from './application/ticketing.port';
import { TicketingService } from './application/ticketing.service';
import { PrismaTicketingRepository } from './infrastructure/prisma-ticketing.repository';
import { SabreClient } from './infrastructure/sabre-client';
import { SabreImportController } from './presentation/sabre.controller';
import { TicketingController } from './presentation/ticketing.controller';
import { TicketRefundController } from './presentation/ticket-refund.controller';

@Module({
  controllers: [
    TicketingController,
    SabreImportController,
    SabreIurController,
    TicketRefundController,
  ],
  providers: [
    TicketingService,
    SabreImportService,
    SabreEnsService,
    SabreIurService,
    { provide: SABRE_PROVIDER, useClass: SabreClient },
    { provide: TICKET_REPOSITORY, useClass: PrismaTicketingRepository },
  ],
})
export class TicketingModule {}
