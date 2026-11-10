import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { AuthGuard } from '@nestjs/passport';
import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { RegisterDto } from './dto/register.dto/register.dto.js';
import { LoginDto } from './dto/login.dto/login.dto.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}
  @Post('register')
  async register(@Body() dto: RegisterDto) {
    return this.authService.register(dto.email, dto.password);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto) {
    return this.authService.login(dto.email, dto.password);
  }

  @Get('vk/start')
  @Header('Cache-Control', 'no-store')
  startVkLogin(@Res({ passthrough: true }) response: Response) {
    const app = Number(process.env.VK_CLIENT_ID);
    const redirectUrl = process.env.VK_REDIRECT_URI;

    if (!Number.isSafeInteger(app) || app <= 0 || !redirectUrl) {
      throw new InternalServerErrorException('VK ID is not configured');
    }

    const state = randomBytes(32).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    response.cookie('__Host-workflow_vk_oauth', `${state}.${codeVerifier}`, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 5 * 60 * 1000,
    });

    return { app, redirectUrl, state, codeChallenge };
  }

  @Get('vk/callback')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard('vk'))
  vkCallback(
    @Req() request: Request & { user: { providerUserId: string } },
    @Res({ passthrough: true }) response: Response,
  ) {
    response.clearCookie('__Host-workflow_vk_oauth', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });

    return this.authService.loginWithVk(request.user.providerUserId);
  }
}
