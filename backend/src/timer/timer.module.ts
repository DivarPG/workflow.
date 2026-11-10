import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TimerGateway } from './timer.gateway.js';
import { TimerService } from './timer.service.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { TimerSettingsController } from './timer-settings.controller.js';
import { TimerPeriodsController } from './timer-periods.controller.js';

@Module({
  imports: [AuthModule, PrismaModule],
  providers: [TimerGateway, TimerService],
  controllers: [TimerSettingsController, TimerPeriodsController],
})
export class TimerModule {}
