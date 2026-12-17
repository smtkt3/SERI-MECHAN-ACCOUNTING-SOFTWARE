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
import { MyInvoisSandboxClient } from './infrastructure/myinvois-sandbox-client';
import {
  MYINVOIS_SANDBOX_CLIENT,
  MyInvoisStatusService,
} from './application/myinvois-status.service';
import { SabreImportController } from './presentation/sabre.controller';
import { TicketingController } from './presentation/ticketing.controller';
import { TicketRefundController } from './presentation/ticket-refund.controller';
import { TICKET_CHANGE_REPOSITORY, TicketChangeService } from './application/ticket-change.service';
import { PrismaTicketChangeRepository } from './infrastructure/prisma-ticket-change.repository';
import { AGENT_ADVANCE_REPOSITORY, AgentAdvanceService } from './application/agent-advance.service';
import { PrismaAgentAdvanceRepository } from './infrastructure/prisma-agent-advance.repository';

@Module({
  controllers: [
    TicketingController,
    SabreImportController,
    SabreIurController,
    TicketRefundController,
  ],
  providers: [
    TicketingService,
    TicketChangeService,
    AgentAdvanceService,
    { provide: AGENT_ADVANCE_REPOSITORY, useClass: PrismaAgentAdvanceRepository },
    { provide: TICKET_CHANGE_REPOSITORY, useClass: PrismaTicketChangeRepository },
    MyInvoisStatusService,
    { provide: MYINVOIS_SANDBOX_CLIENT, useClass: MyInvoisSandboxClient },
    SabreImportService,
    SabreEnsService,
    SabreIurService,
    { provide: SABRE_PROVIDER, useClass: SabreClient },
    { provide: TICKET_REPOSITORY, useClass: PrismaTicketingRepository },
  ],
})
export class TicketingModule {}
