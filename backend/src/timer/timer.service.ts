import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createClient } from 'redis';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import type { TimerSettings } from '../generated/prisma/client.js';

export type TimerState = {
  kind: 'WORK' | 'SHORT_BREAK' | 'LONG_BREAK';
  startedAt: number;
  periodId?: string;
  plannedSeconds?: number;
} & ({ endsAt: number } | { remainingMs: number });

type TimerAction = 'pause' | 'resume' | 'cancel';

const deadlinesKey = 'timer:deadlines';

const transitionScript = `
  local key = KEYS[1]
  local deadlines = KEYS[2]
  local action = ARGV[1]
  local userId = ARGV[2]

  local function removeTimer()
    redis.call('DEL', key)
    redis.call('ZREM', deadlines, userId)
  end

  local function storeRunningTimer(value)
    local timer = cjson.decode(value)
    redis.call('SET', key, value)
    redis.call('ZADD', deadlines, timer.endsAt, userId)
  end

  local saved = redis.call('GET', key)

  if not saved then
    if action ~= 'start' then
      redis.call('ZREM', deadlines, userId)
      return nil
    end

   storeRunningTimer(ARGV[3])
    return ARGV[3]
  end

  local state = cjson.decode(saved)
  local tracksHistory = state.periodId and state.plannedSeconds
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  local isDue = state.endsAt and state.endsAt <= now

  if action == 'due' then
    if tracksHistory and isDue then
      return saved
    end
    return nil
  end

  if action == 'finish' then
  if state.periodId ~= ARGV[3] then
    return 0
  end

  if ARGV[4] == '' then
    removeTimer()
  else
    storeRunningTimer(ARGV[4])
  end

  return 1
end

  if action == 'start' then
    if tracksHistory and state.endsAt then
      redis.call('PERSIST', key)
      redis.call('ZADD', deadlines, state.endsAt, userId)
    end
    return saved
  end

  if tracksHistory and isDue then
    return saved
  end

  if action == 'cancel' then
    removeTimer()
    return nil
  end

  if action == 'pause' and state.endsAt then
    state.remainingMs = state.endsAt - now
    state.endsAt = nil

    local updated = cjson.encode(state)
    redis.call('SET', key, updated)
    redis.call('ZREM', deadlines, userId)
    return updated
  end

  if action == 'resume' and state.remainingMs then
    state.endsAt = now + state.remainingMs
    state.remainingMs = nil

    local updated = cjson.encode(state)
    if tracksHistory then
      redis.call('SET', key, updated)
      redis.call('ZADD', deadlines, state.endsAt, userId)
    else
      redis.call('SET', key, updated, 'PXAT', string.format('%.0f', state.endsAt))
    end
    return updated
  end

  return saved
`;

@Injectable()
export class TimerService implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly prisma: PrismaService) {}
  private readonly logger = new Logger(TimerService.name);
  private readonly redis = createClient({ url: process.env.REDIS_URL });

  private runTimerScript(
    userId: string,
    action: TimerAction | 'start' | 'due' | 'finish',
    value = '',
    nextValue = '',
  ) {
    return this.redis.eval(transitionScript, {
      keys: [`timer:${userId}`, deadlinesKey],
      arguments: [action, userId, value, nextValue],
    });
  }

  async onModuleInit() {
    this.redis.on('error', (error) => this.logger.error(error.message));
    await this.redis.connect();
  }

  onModuleDestroy() {
    if (this.redis.isOpen) {
      this.redis.destroy();
    }
  }

  async getState(userId: string): Promise<TimerState | null> {
    const saved = await this.redis.get(`timer:${userId}`);
    return saved === null ? null : (JSON.parse(saved) as TimerState);
  }

  async start(userId: string): Promise<TimerState> {
    const settings = await this.getSettings(userId);
    const state = await this.planNextPeriod(userId, settings);

    const saved = await this.runTimerScript(
      userId,
      'start',
      JSON.stringify(state),
    );

    if (typeof saved !== 'string') {
      throw new Error('Redis did not return the active timer');
    }

    return JSON.parse(saved) as TimerState;
  }

  async updateSettings(
    userId: string,
    changes: Partial<Omit<TimerSettings, 'userId' | 'updatedAt'>>,
  ) {
    if (Object.values(changes).every((value) => value === undefined)) {
      return this.getSettings(userId);
    }

    return this.prisma.timerSettings.upsert({
      where: { userId },
      update: changes,
      create: { ...changes, userId },
      omit: { userId: true, updatedAt: true },
    });
  }

  async getSettings(userId: string) {
    const settings = await this.prisma.timerSettings.findUnique({
      where: { userId },
      omit: { userId: true, updatedAt: true },
    });

    return (
      settings ?? {
        workMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 30,
        longBreakEvery: 4,
        autoStartBreaks: false,
        autoStartWork: false,
      }
    );
  }

  private async planNextPeriod(
    userId: string,
    settings: Omit<TimerSettings, 'userId' | 'updatedAt'>,
  ): Promise<TimerState> {
    const kind = await this.getNextPeriodKind(
      userId,
      settings?.longBreakEvery ?? 4,
    );
    const minutesByKind = {
      WORK: settings?.workMinutes ?? 25,
      SHORT_BREAK: settings?.shortBreakMinutes ?? 5,
      LONG_BREAK: settings?.longBreakMinutes ?? 30,
    };

    const plannedSeconds = minutesByKind[kind] * 60;
    const startedAt = Date.now();

    return {
      periodId: randomUUID(),
      kind,
      plannedSeconds,
      startedAt,
      endsAt: startedAt + plannedSeconds * 1000,
    };
  }
  private async getNextPeriodKind(
    userId: string,
    longBreakEvery: number,
  ): Promise<TimerState['kind']> {
    const lastPeriod = await this.prisma.periodRecord.findFirst({
      where: { userId, status: 'COMPLETED' },
      orderBy: { endedAt: 'desc' },
      select: { kind: true },
    });

    if (lastPeriod?.kind !== 'WORK') {
      return 'WORK';
    }

    const workCount = await this.countWorkSinceLongBreak(userId);
    return workCount >= longBreakEvery ? 'LONG_BREAK' : 'SHORT_BREAK';
  }

  private async countWorkSinceLongBreak(userId: string): Promise<number> {
    const lastLongBreak = await this.prisma.periodRecord.findFirst({
      where: { userId, kind: 'LONG_BREAK', status: 'COMPLETED' },
      orderBy: { endedAt: 'desc' },
      select: { endedAt: true },
    });

    return this.prisma.periodRecord.count({
      where: {
        userId,
        kind: 'WORK',
        status: 'COMPLETED',
        ...(lastLongBreak ? { endedAt: { gt: lastLongBreak.endedAt } } : {}),
      },
    });
  }

  async transition(
    userId: string,
    action: TimerAction,
  ): Promise<TimerState | null> {
    const updated = await this.runTimerScript(userId, action);

    return typeof updated === 'string'
      ? (JSON.parse(updated) as TimerState)
      : null;
  }

  async saveCompletedPeriod(
    userId: string,
    state: TimerState,
  ): Promise<boolean> {
    if (
      !('endsAt' in state) ||
      state.endsAt > Date.now() ||
      !state.periodId ||
      state.plannedSeconds === undefined
    ) {
      return false;
    }

    await this.prisma.periodRecord.createMany({
      data: [
        {
          id: state.periodId,
          userId,
          kind: state.kind,
          status: 'COMPLETED',
          plannedSeconds: state.plannedSeconds,
          elapsedSeconds: state.plannedSeconds,
          startedAt: new Date(state.startedAt),
          endedAt: new Date(state.endsAt),
        },
      ],
      skipDuplicates: true,
    });

    return true;
  }

  async completeDueTimers(): Promise<string[]> {
    const userIds = await this.redis.zRangeByScore(
      deadlinesKey,
      '-inf',
      Date.now(),
      { LIMIT: { offset: 0, count: 100 } },
    );
    const completed: string[] = [];

    for (const userId of userIds) {
      try {
        if (await this.completeTimer(userId)) {
          completed.push(userId);
        }
      } catch (error) {
        this.logger.error('Failed to complete a timer', error);
      }
    }

    return completed;
  }

  private async completeTimer(userId: string): Promise<boolean> {
    const saved = await this.runTimerScript(userId, 'due');
    if (typeof saved !== 'string') return false;

    const state = JSON.parse(saved) as TimerState;
    if (!state.periodId || !(await this.saveCompletedPeriod(userId, state))) {
      return false;
    }

    const settings = await this.getSettings(userId);
    const autoStart =
      state.kind === 'WORK'
        ? settings?.autoStartBreaks
        : settings?.autoStartWork;
    const nextState = autoStart
      ? await this.planNextPeriod(userId, settings)
      : null;

    const result = await this.runTimerScript(
      userId,
      'finish',
      state.periodId,
      nextState ? JSON.stringify(nextState) : '',
    );

    return result === 1;
  }

  listPeriods(userId: string) {
    return this.prisma.periodRecord.findMany({
      where: { userId },
      orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
      take: 50,
      select: {
        id: true,
        kind: true,
        status: true,
        plannedSeconds: true,
        elapsedSeconds: true,
        startedAt: true,
        endedAt: true,
        tagId: true,
      },
    });
  }
}
