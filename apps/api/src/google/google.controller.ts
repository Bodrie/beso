import { Body, Controller, Delete, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  type AuthProviders,
  type GoogleLink,
  authProvidersSchema,
  googleLinkRequestSchema,
  googleLinkSchema,
} from '@beso/shared';
import type { Request, Response } from 'express';
import { ZodResponse, createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { type AuthUser, requestMeta } from '../auth/auth.types.js';
import { REFRESH_COOKIE, readCookie, setAuthCookies } from '../auth/cookies.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Public } from '../auth/public.decorator.js';
import { API_PREFIX } from '../common/constants.js';
import { badRequest } from '../common/errors.js';
import type { Env } from '../config/env.js';
import { GOOGLE_ROUND_TRIP_MS, GoogleService } from './google.service.js';

const STATE_COOKIE = 'google_oauth';
/** Sent back only to the round trip's own routes. */
const STATE_COOKIE_PATH = `/${API_PREFIX}/auth/google`;

/** A round trip is two requests; thirty a minute from one address is a busy household. */
const ROUND_TRIP_THROTTLE = { default: { limit: 30, ttl: 60_000 } };

class AuthProvidersDto extends createZodDto(authProvidersSchema) {}
class GoogleLinkDto extends createZodDto(googleLinkSchema) {}
class GoogleLinkRequestDto extends createZodDto(googleLinkRequestSchema) {}
/** An invite link's code, carried along so an account the round trip creates knows its inviter. */
class StartQueryDto extends createZodDto(z.object({ invite: z.string().max(64).optional() })) {}
/** What Google appends to the callback: bounded, the rest is the service's to judge. */
class CallbackQueryDto extends createZodDto(
  z.object({
    code: z.string().max(4096).optional(),
    state: z.string().max(512).optional(),
    error: z.string().max(128).optional(),
  }),
) {}

@ApiTags('auth')
@Controller('auth')
export class GoogleController {
  private readonly webUrl: string;

  constructor(
    private readonly google: GoogleService,
    private readonly auth: AuthService,
    config: ConfigService<Env, true>,
  ) {
    this.webUrl = config.get('WEB_URL', { infer: true }).replace(/\/+$/, '');
  }

  /** Which other ways in are switched on here; the sign-in page asks before it offers any. */
  @Public()
  @Get('providers')
  @ZodResponse({ status: 200, type: AuthProvidersDto })
  providers(): AuthProviders {
    return { google: this.google.enabled };
  }

  /** "Continue with Google": a plain link, so it works before any script has loaded. */
  @Public()
  @Get('google/start')
  @Throttle(ROUND_TRIP_THROTTLE)
  start(@Query() query: StartQueryDto, @Res() res: Response): void {
    const round = this.google.begin({ inviteCode: query.invite });
    if (!round) return res.redirect(302, `${this.webUrl}/login?google=off`);
    this.remember(res, round.cookie);
    res.redirect(302, round.url);
  }

  /**
   * Connecting Google from Settings starts with a request the session made itself (a POST,
   * so another site cannot start it) and with the password, like adding a passkey: the
   * answer is where to send the browser.
   */
  @Post('google/link')
  @ZodResponse({ status: 200, type: GoogleLinkDto })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async link(
    @CurrentUser() user: AuthUser,
    @Body() body: GoogleLinkRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GoogleLink> {
    const round = await this.google.beginLink(user.id, body.password);
    if (!round) throw badRequest('Signing in with Google is not switched on here');
    this.remember(res, round.cookie);
    return { url: round.url };
  }

  @Delete('google')
  @HttpCode(204)
  disconnect(@CurrentUser() user: AuthUser): Promise<void> {
    return this.google.disconnect(user.id);
  }

  /** Where Google sends the browser back: it ends on a page of the web app, whatever happened. */
  @Public()
  @Get('google/callback')
  @Throttle(ROUND_TRIP_THROTTLE)
  async callback(
    @Query() query: CallbackQueryDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.google.finish(
      query,
      {
        state: readCookie(req.cookies, STATE_COOKIE),
        refreshToken: readCookie(req.cookies, REFRESH_COOKIE),
      },
      requestMeta(req),
    );
    res.clearCookie(STATE_COOKIE, { ...this.cookieBase(), path: STATE_COOKIE_PATH });
    if (result.tokens) setAuthCookies(res, result.tokens, this.auth.cookieSettings);
    const page = result.linking ? '/settings' : result.outcome === null ? '/' : '/login';
    const suffix = result.outcome === null ? '' : `?google=${result.outcome}`;
    res.redirect(302, `${this.webUrl}${page}${suffix}`);
  }

  private cookieBase() {
    return { httpOnly: true, secure: this.auth.cookieSettings.secure, sameSite: 'lax' as const };
  }

  private remember(res: Response, cookie: string): void {
    res.cookie(STATE_COOKIE, cookie, {
      ...this.cookieBase(),
      path: STATE_COOKIE_PATH,
      maxAge: GOOGLE_ROUND_TRIP_MS,
    });
  }
}
