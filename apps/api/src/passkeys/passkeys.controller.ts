import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { MeResponse, Paginated } from '@beso/shared';
import type { Passkey, PasskeyOptions } from '@beso/shared/passkeys';
import type { Request, Response } from 'express';
import { ZodResponse } from 'nestjs-zod';
import { type AuthUser, requestMeta } from '../auth/auth.types.js';
import { setAuthCookies } from '../auth/cookies.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Public } from '../auth/public.decorator.js';
import { AuthService } from '../auth/auth.service.js';
import { IdParamDto } from '../common/params.dto.js';
import { MeResponseDto } from '../common/responses.dto.js';
import {
  AddPasskeyDto,
  PasskeyDto,
  PasskeyListDto,
  PasskeyOptionsDto,
  PasskeyOptionsRequestDto,
  PasskeySignInDto,
} from './passkeys.dto.js';
import { PasskeysService } from './passkeys.service.js';

/** Nobody is named when a passkey sign-in starts, so the bound is per address alone. */
const SIGN_IN_THROTTLE = { default: { limit: 20, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth/passkeys')
export class PasskeysController {
  constructor(
    private readonly passkeys: PasskeysService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @ZodResponse({ status: 200, type: PasskeyListDto })
  list(@CurrentUser() user: AuthUser): Promise<Paginated<Passkey>> {
    return this.passkeys.list(user.id);
  }

  /** The first half of adding a passkey: the password, answered with what the browser needs. */
  @Post('options')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ZodResponse({ status: 200, type: PasskeyOptionsDto })
  registrationOptions(
    @CurrentUser() user: AuthUser,
    @Body() body: PasskeyOptionsRequestDto,
  ): Promise<PasskeyOptions> {
    return this.passkeys.registrationOptions(user.id, body.password);
  }

  /** The second half: what the browser made, with the name the member gives it. */
  @Post()
  @ZodResponse({ status: 201, type: PasskeyDto })
  add(@CurrentUser() user: AuthUser, @Body() body: AddPasskeyDto): Promise<Passkey> {
    return this.passkeys.add(user.id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<void> {
    return this.passkeys.remove(user.id, params.id);
  }

  @Public()
  @Post('sign-in/options')
  @Throttle(SIGN_IN_THROTTLE)
  @ZodResponse({ status: 200, type: PasskeyOptionsDto })
  signInOptions(): Promise<PasskeyOptions> {
    return this.passkeys.signInOptions();
  }

  /** Answers like `POST /auth/login`: the session's cookies and the member. */
  @Public()
  @Post('sign-in')
  @Throttle(SIGN_IN_THROTTLE)
  @ZodResponse({ status: 200, type: MeResponseDto })
  async signIn(
    @Body() body: PasskeySignInDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MeResponse> {
    const { user, tokens } = await this.passkeys.signIn(body.response, requestMeta(req));
    setAuthCookies(res, tokens, this.auth.cookieSettings);
    return { user };
  }
}
