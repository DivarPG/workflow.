import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createClient } from 'redis';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

export type TimerState = {
  kind: 'WORK';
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

  local saved = redis.call('GET', key)

  if not saved then
    if action ~= 'start' then
      redis.call('ZREM', deadlines, userId)
      return nil
    end

    local initial = cjson.decode(ARGV[3])
    redis.call('SET', key, ARGV[3])
    redis.call('ZADD', deadlines, initial.endsAt, userId)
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

  if action == 'clear' then
    if state.periodId == ARGV[3] then
      removeTimer()
      return 1
    end
    return 0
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
    action: TimerAction | 'start' | 'due' | 'clear',
    value = '',
  ) {
    return this.redis.eval(transitionScript, {
      keys: [`timer:${userId}`, deadlinesKey],
      arguments: [action, userId, value],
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
    const startedAt = Date.now();
    const plannedSeconds = 25 * 60;

    const state = {
      periodId: randomUUID(),
      kind: 'WORK' as const,
      plannedSeconds,
      startedAt,
      endsAt: startedAt + plannedSeconds * 1000,
    };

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
        const saved = await this.runTimerScript(userId, 'due');
        if (typeof saved !== 'string') continue;

        const state = JSON.parse(saved) as TimerState;
        if (
          !state.periodId ||
          !(await this.saveCompletedPeriod(userId, state))
        ) {
          continue;
        }

        const removed = await this.runTimerScript(
          userId,
          'clear',
          state.periodId,
        );
        if (removed === 1) completed.push(userId);
      } catch (error) {
        this.logger.error('Failed to complete a timer', error);
      }
    }

    return completed;
  }
}
