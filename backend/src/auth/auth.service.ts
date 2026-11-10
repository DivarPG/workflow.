import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { hash, verify } from 'argon2';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '../generated/prisma/client.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async register(email: string, password: string) {
    const passwordHash = await hash(password);

    try {
      const user = await this.prisma.user.create({
        data: { email, passwordHash, settings: { create: {} } },
        select: { id: true },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Пользователь с такой почтой уже зарегистрирован',
        );
      }
      throw error;
    }
  }

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user?.passwordHash || !(await verify(user.passwordHash, password))) {
      throw new UnauthorizedException('Неверная почта или пароль');
    }
    return this.generateToken(user.id);
  }

  async loginWithVk(providerUserId: string) {
    const vkAccount = { provider: 'VK' as const, providerUserId };
    const where = { provider_providerUserId: vkAccount };
    const select = { userId: true } as const;

    let account: { userId: string } | null;

    try {
      account = await this.prisma.oAuthAccount.upsert({
        where,
        update: {},
        create: {
          ...vkAccount,
          user: { create: { settings: { create: {} } } },
        },
        select,
      });
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      ) {
        throw error;
      }

      account = await this.prisma.oAuthAccount.findUnique({ where, select });
      if (!account) {
        throw error;
      }
    }

    return this.generateToken(account.userId);
  }

  private generateToken(userId: string) {
    const payload = { sub: userId };
    return { access_token: this.jwtService.sign(payload) };
  }
}
