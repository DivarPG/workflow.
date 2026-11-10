import {
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import CustomStrategy from 'passport-custom';

@Injectable()
export class VkStrategy extends PassportStrategy(CustomStrategy, 'vk') {
  async validate(request: Request): Promise<{ providerUserId: string }> {
    const { code, device_id: deviceId, state } = request.query;

    const cookiePrefix = '__Host-workflow_vk_oauth=';
    const cookie = request.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(cookiePrefix));

    const [expectedState, codeVerifier] =
      cookie?.slice(cookiePrefix.length).split('.') ?? [];

    if (
      typeof code !== 'string' ||
      !code ||
      typeof deviceId !== 'string' ||
      !deviceId ||
      typeof state !== 'string' ||
      !state ||
      state !== expectedState ||
      !codeVerifier
    ) {
      throw new UnauthorizedException(
        'Недействительная попытка входа через VK',
      );
    }

    const clientId = process.env.VK_CLIENT_ID;
    const redirectUri = process.env.VK_REDIRECT_URI;

    if (!clientId || !redirectUri) {
      throw new InternalServerErrorException('VK ID is not configured');
    }

    const url = new URL('https://id.vk.ru/oauth2/auth');
    url.search = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      device_id: deviceId,
      code_verifier: codeVerifier,
      state,
    }).toString();

    const response = await fetch(url, {
      method: 'POST',
      body: new URLSearchParams({ code }),
      signal: AbortSignal.timeout(10_000),
    });

    const result: {
      error?: unknown;
      state?: unknown;
      user_id?: unknown;
    } | null = await response.json();

    if (
      !response.ok ||
      !result ||
      result.error ||
      result.state !== state ||
      typeof result.user_id !== 'number' ||
      !Number.isSafeInteger(result.user_id) ||
      result.user_id <= 0
    ) {
      throw new UnauthorizedException('Не удалось подтвердить вход через VK');
    }

    return { providerUserId: String(result.user_id) };
  }
}
