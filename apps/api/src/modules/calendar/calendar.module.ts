import { Module } from '@nestjs/common';
import { CALENDAR_REPOSITORY, CalendarService } from './application/calendar.service';
import { PrismaCalendar } from './infrastructure/prisma-calendar';
import { CalendarController } from './presentation/calendar.controller';

@Module({
  controllers: [CalendarController],
  providers: [CalendarService, { provide: CALENDAR_REPOSITORY, useClass: PrismaCalendar }],
})
export class CalendarModule {}
