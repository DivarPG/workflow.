import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { OnGatewayConnection, OnGatewayInit } from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { TimerService, TimerState } from './timer.service.js';
import { Cron } from '@nestjs/schedule';

@WebSocketGateway({ namespace: '/timer' })
export class TimerGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer()
  private namespace!: Namespace;

  constructor(
    private readonly jwtService: JwtService,
    private readonly timerService: TimerService,
  ) {}
  afterInit(namespace: Namespace) {
    namespace.use(async (socket, next) => {
      const token: unknown = socket.handshake.auth.token;

      if (typeof token !== 'string' || !token) {
        return next(new Error('Unauthorized'));
      }

      try {
        const payload = await this.jwtService.verifyAsync<{
          sub?: unknown;
          exp?: unknown;
        }>(token, { algorithms: ['HS256'] });

        if (
          typeof payload.sub !== 'string' ||
          !payload.sub ||
          typeof payload.exp !== 'number'
        ) {
          return next(new Error('Unauthorized'));
        }

        socket.data.userId = payload.sub;
        socket.data.expiresAt = payload.exp * 1000;
      } catch {
        return next(new Error('Unauthorized'));
      }

      next();
    });
  }

  handleConnection(socket: Socket) {
    void socket.join(`user:${socket.data.userId}`);

    const expiresInMs = Math.max(0, socket.data.expiresAt - Date.now());
    const timeout = setTimeout(() => socket.disconnect(), expiresInMs);

    socket.once('disconnect', () => clearTimeout(timeout));
  }

  @SubscribeMessage('timer:get')
  async getTimer(@ConnectedSocket() socket: Socket) {
    const state = await this.timerService.getState(socket.data.userId);
    return { state };
  }

  @SubscribeMessage('timer:start')
  async startTimer(@ConnectedSocket() socket: Socket) {
    const userId = socket.data.userId;
    const state = await this.timerService.start(userId);

    this.namespace.to(`user:${userId}`).emit('timer:state', state);

    return { state };
  }

  @SubscribeMessage('timer:pause')
  async pauseTimer(@ConnectedSocket() socket: Socket) {
    const userId: string = socket.data.userId;
    return this.publishState(
      userId,
      await this.timerService.transition(userId, 'pause'),
    );
  }

  @SubscribeMessage('timer:resume')
  async resumeTimer(@ConnectedSocket() socket: Socket) {
    const userId: string = socket.data.userId;
    return this.publishState(
      userId,
      await this.timerService.transition(userId, 'resume'),
    );
  }

  @SubscribeMessage('timer:cancel')
  async cancelTimer(@ConnectedSocket() socket: Socket) {
    const userId: string = socket.data.userId;
    return this.publishState(
      userId,
      await this.timerService.transition(userId, 'cancel'),
    );
  }

  private publishState(userId: string, state: TimerState | null) {
    this.namespace.to(`user:${userId}`).emit('timer:state', state);
    return { state };
  }

  @Cron('* * * * * *', { waitForCompletion: true })
  async completeTimers() {
    const completed = await this.timerService.completeDueTimers();

    for (const userId of completed) {
      const current = await this.timerService.getState(userId);
      this.publishState(userId, current);
    }
  }
}
