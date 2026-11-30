import { Module } from '@nestjs/common';
import { TICKET_REPOSITORY } from './application/ticketing.port';
import { TicketingService } from './application/ticketing.service';
import { PrismaTicketingRepository } from './infrastructure/prisma-ticketing.repository';
import { TicketingController } from './presentation/ticketing.controller';

@Module({
  controllers: [TicketingController],
  providers: [
    TicketingService,
    { provide: TICKET_REPOSITORY, useClass: PrismaTicketingRepository },
  ],
})
export class TicketingModule {}
