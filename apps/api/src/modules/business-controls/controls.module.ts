import { Module } from '@nestjs/common';
import { CONTROLS, ControlsService } from './application/controls.service';
import { ControlsRepository } from './infrastructure/controls.repository';
import { ControlsController } from './presentation/controls.controller';

@Module({
  controllers: [ControlsController],
  providers: [ControlsService, { provide: CONTROLS, useClass: ControlsRepository }],
})
export class ControlsModule {}
