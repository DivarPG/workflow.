import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { TimerService } from './timer.service.js';

type AuthenticatedRequest = Request & {
  user: { userId: string };
};

@Controller('timer/periods')
@UseGuards(AuthGuard('jwt'))
export class TimerPeriodsController {
  constructor(private readonly timerService: TimerService) {}

  @Get()
  listPeriods(@Req() request: AuthenticatedRequest) {
    return this.timerService.listPeriods(request.user.userId);
  }
}
