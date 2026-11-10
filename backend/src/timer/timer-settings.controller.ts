import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { TimerService } from './timer.service.js';
import { UpdateTimerSettingsDto } from './dto/update-timer-settings.dto.js';

type AuthenticatedRequest = Request & {
  user: { userId: string };
};

@Controller('timer/settings')
@UseGuards(AuthGuard('jwt'))
export class TimerSettingsController {
  constructor(private readonly timerService: TimerService) {}

  @Get()
  getSettings(@Req() request: AuthenticatedRequest) {
    return this.timerService.getSettings(request.user.userId);
  }

  @Patch()
  updateSettings(
    @Req() request: AuthenticatedRequest,
    @Body() dto: UpdateTimerSettingsDto,
  ) {
    return this.timerService.updateSettings(request.user.userId, dto);
  }
}
