import { createHash, randomBytes } from 'node:crypto';
import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type GoogleOutcome, NO_PASSWORD_YET } from '@beso/shared';
import { AuthService } from '../auth/auth.service.js';
import type { IssuedTokens, RequestMeta } from '../auth/auth.types.js';
import { assertPassword } from '../auth/password.js';
import { RefreshTokensService } from '../auth/refresh-tokens.service.js';
import { API_PREFIX } from '../common/constants.js';
import { badRequest, notFound } from '../common/errors.js';
import type { Env } from '../config/env.js';
import { EmailService } from '../email/email.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GOOGLE_CLIENT, type GoogleClient, type GoogleProfile } from './google.client.js';
import { openState, sameText, sealState } from './oauth-state.js';

/** How long a browser has to come back from Google. */
export const GOOGLE_ROUND_TRIP_MS = 10 * 60 * 1000;
const NAME_MAX_LENGTH = 80;

const token = (bytes: number): string => randomBytes(bytes).toString('base64url');

/** How a round trip ended: a session to start, or a word for the page it lands on. */
export type GoogleResult = {
  /** Null when the member is simply signed in. */
  outcome: GoogleOutcome | null;
  /** Whether it was a member connecting Google from Settings (the landing page differs). */
  linking: boolean;
  tokens?: IssuedTokens;
};

/**
 * Sign in with Google (ADR 0028): the authorization code flow with PKCE, run by the API. A
 * round trip is tied to the browser that started it by a sealed cookie; Google's word is
 * taken only for addresses it has verified; an account is found by Google's own id for the
 * person, never by the address; and an address that already has an account here is never
 * connected to Google from the outside, only by its owner from Settings.
 */
@Injectable()
export class GoogleService {
  private readonly logger = new Logger(GoogleService.name);
  private readonly secret: string;
  private readonly redirectUri: string;

  constructor(
    @Inject(GOOGLE_CLIENT) private readonly client: GoogleClient | null,
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly refreshTokens: RefreshTokensService,
    private readonly email: EmailService,
    config: ConfigService<Env, true>,
  ) {
    this.secret = config.get('JWT_SECRET', { infer: true });
    const webUrl = config.get('WEB_URL', { infer: true }).replace(/\/+$/, '');
    // The web app and the API share an origin (the web proxies `/api`), so this is the
    // address registered with Google and the one the state cookie is sent back to.
    this.redirectUri = `${webUrl}/${API_PREFIX}/auth/google/callback`;
  }

  /** Off without an OAuth client in the environment: nothing is offered, nothing is asked. */
  get enabled(): boolean {
    return this.client !== null;
  }

  /**
   * Starts a round trip: where to send the browser, and the sealed state to give it as a
   * cookie. Null when Google sign-in is off.
   */
  begin(
    purpose: { linkUserId?: string; inviteCode?: string },
    now = new Date(),
  ): { url: string; cookie: string } | null {
    if (!this.client) return null;
    const state = token(24);
    const verifier = token(48);
    const nonce = token(24);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    return {
      url: this.client.authorizationUrl({ state, challenge, nonce, redirectUri: this.redirectUri }),
      cookie: sealState(
        {
          state,
          verifier,
          nonce,
          linkUserId: purpose.linkUserId ?? null,
          inviteCode: purpose.inviteCode ?? null,
          expiresAt: now.getTime() + GOOGLE_ROUND_TRIP_MS,
        },
        this.secret,
      ),
    };
  }

  /**
   * A member connecting Google from Settings. It starts with the password, as adding a
   * passkey does (ADR 0027): a session alone must not be able to add a way in.
   */
  async beginLink(
    userId: string,
    password: string,
    now = new Date(),
  ): Promise<{ url: string; cookie: string } | null> {
    if (!this.client) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (!user) throw notFound('User not found');
    await assertPassword(user.passwordHash, password, 'password');
    return this.begin({ linkUserId: userId }, now);
  }

  /**
   * The browser is back from Google: what it brought, against what it was sent with (`cookies`:
   * the sealed state, and the refresh token that says whose session the browser holds now).
   */
  async finish(
    query: { code?: string; state?: string; error?: string },
    cookies: { state: string | undefined; refreshToken: string | undefined },
    meta: RequestMeta,
    now = new Date(),
  ): Promise<GoogleResult> {
    const sealed = openState(cookies.state, this.secret, now);
    const linking = sealed !== null && sealed.linkUserId !== null;
    const end = (outcome: GoogleOutcome): GoogleResult => ({ outcome, linking });
    if (!this.client) return end('off');
    // Not the browser that started it, or too late: nothing Google says is listened to.
    if (!sealed || !query.state || !sameText(query.state, sealed.state)) return end('failed');
    if (query.error) return end(query.error === 'access_denied' ? 'cancelled' : 'failed');
    if (!query.code) return end('failed');
    // Connecting is the doing of a session: the browser must still hold the one that asked
    // (a member who signed out meanwhile, or another who signed in, connects nothing).
    if (sealed.linkUserId !== null && !(await this.holds(cookies.refreshToken, sealed.linkUserId)))
      return end('failed');

    let profile: GoogleProfile;
    try {
      profile = await this.client.exchange({
        code: query.code,
        verifier: sealed.verifier,
        nonce: sealed.nonce,
        redirectUri: this.redirectUri,
      });
    } catch (error) {
      this.logger.warn({ err: error }, 'A Google sign-in could not be completed');
      return end('failed');
    }
    if (!profile.emailVerified) return end('unverified');

    const identity = await this.prisma.identity.findUnique({
      where: { provider_subject: { provider: 'google', subject: profile.subject } },
      select: { userId: true },
    });
    if (sealed.linkUserId !== null) {
      return end(await this.connect(sealed.linkUserId, profile, identity?.userId ?? null));
    }
    if (identity) return this.signIn(identity.userId, meta);

    // Nobody is connected to this Google account. An address that has an account here is its
    // owner's to connect, from inside that account: Google's word is not a way into it.
    const known = await this.prisma.user.count({ where: { email: profile.email } });
    if (known > 0) return end('exists');
    try {
      const userId = await this.auth.registerVerified({
        email: profile.email,
        name: (profile.name ?? profile.email.split('@')[0] ?? 'New member').slice(
          0,
          NAME_MAX_LENGTH,
        ),
        inviteCode: sealed.inviteCode ?? undefined,
      });
      await this.prisma.identity.create({
        data: { userId, provider: 'google', subject: profile.subject, email: profile.email },
      });
      return await this.signIn(userId, meta);
    } catch (error) {
      // Two tabs finishing the same first sign-in: one made the account, the other lost.
      this.logger.warn({ err: error }, 'An account could not be made from a Google sign-in');
      return end('failed');
    }
  }

  private async holds(refreshToken: string | undefined, userId: string): Promise<boolean> {
    if (!refreshToken) return false;
    return (await this.refreshTokens.liveSignIn(refreshToken, userId)) !== null;
  }

  private async signIn(userId: string, meta: RequestMeta): Promise<GoogleResult> {
    try {
      const { tokens } = await this.auth.signInAs(userId, meta);
      return { outcome: null, linking: false, tokens };
    } catch (error) {
      if (error instanceof ForbiddenException) return { outcome: 'suspended', linking: false };
      throw error;
    }
  }

  /** A member connecting Google from Settings: theirs if it is nobody else's. */
  private async connect(
    userId: string,
    profile: GoogleProfile,
    connectedTo: string | null,
  ): Promise<GoogleOutcome> {
    if (connectedTo !== null) return connectedTo === userId ? 'connected' : 'taken';
    try {
      await this.prisma.identity.create({
        data: { userId, provider: 'google', subject: profile.subject, email: profile.email },
      });
    } catch (error) {
      const clash = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      // The member has another Google account connected already.
      if (clash) return 'taken';
      throw error;
    }
    this.notify(userId, profile.email, true);
    this.logger.log({ userId }, 'Google connected');
    return 'connected';
  }

  /**
   * Disconnects Google from the member's account. Not from an account whose only way in it
   * is: a member without a password sets one first.
   */
  async disconnect(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        passwordHash: true,
        identities: { where: { provider: 'google' }, select: { id: true, email: true } },
      },
    });
    const [identity] = user?.identities ?? [];
    if (!user || !identity) throw notFound('No Google account is connected');
    if (user.passwordHash === null) throw badRequest(NO_PASSWORD_YET);
    await this.prisma.identity.delete({ where: { id: identity.id } });
    this.notify(userId, identity.email, false);
    this.logger.log({ userId }, 'Google disconnected');
  }

  /** Not awaited: the change is done whether or not the notice can be delivered. */
  private notify(userId: string, googleEmail: string, connected: boolean): void {
    void this.prisma.user
      .findUniqueOrThrow({ where: { id: userId }, select: { email: true, name: true } })
      .then((user) => this.email.sendGoogleChanged(user, googleEmail, connected))
      .catch((error: unknown) =>
        this.logger.warn({ err: error, userId }, 'Could not send the Google notice'),
      );
  }
}
