import { Module } from '@nestjs/common';
import { STAFF_CHAT, StaffChatService } from './application/staff-chat.service';
import { PrismaStaffChat } from './infrastructure/prisma-staff-chat';
import { StaffChatController } from './presentation/staff-chat.controller';

@Module({
  controllers: [StaffChatController],
  providers: [StaffChatService, { provide: STAFF_CHAT, useClass: PrismaStaffChat }],
})
export class StaffChatModule {}
