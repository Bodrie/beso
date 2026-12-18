import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  ChangeEmailData,
  ChangePasswordData,
  ConfirmEmailChangeResponse,
  LoginData,
  RegisterData,
  Session,
  UserPrivate,
} from '@beso/shared';
import { listedRole } from '../admin/admin-role.js';
import { CAPTCHA, CaptchaUnavailableError, type CaptchaVerifier } from '../captcha/captcha.js';
import {
  badRequest,
  conflict,
  notFound,
  serviceUnavailable,
  suspended,
  tooManyRequests,
  unauthorized,
  validationError,
} from '../common/errors.js';
import type { Env } from '../config/env.js';
import { EmailService } from '../email/email.service.js';
import { UserRegisteredEvent, UserVerifiedEvent } from '../events/user.events.js';
import { InvitesService } from '../invites/invites.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccessTokensService } from '../tokens/access-tokens.service.js';
import { UsersService } from '../users/users.service.js';
import type { IssuedTokens, RequestMeta } from './auth.types.js';
import type { CookieSettings } from './cookies.js';
import { EmailTokensService, INVALID_LINK } from './email-tokens.service.js';
import { assertPassword, dummyPasswordHash, hashPassword, verifyPassword } from './password.js';
import { RefreshTokensService } from './refresh-tokens.service.js';
import { describeUserAgent, maskIp } from './user-agent.js';

export type AuthResult = { user: UserPrivate; tokens: IssuedTokens };
/** A verified session continued in the browser that already held it (see verifyEmail). */
export type VerifiedSession = { user: UserPrivate; accessToken: string };

@Injectable()
export class AuthService {
  readonly cookieSettings: CookieSettings;
  private readonly logger = new Logger(AuthService.name);
  private readonly adminEmails: string[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly accessTokens: AccessTokensService,
    private readonly refreshTokens: RefreshTokensService,
    private readonly emailTokens: EmailTokensService,
    private readonly email: EmailService,
    private readonly events: EventEmitter2,
    @Inject(CAPTCHA) private readonly captcha: CaptchaVerifier,
    private readonly invites: InvitesService,
    config: ConfigService<Env, true>,
  ) {
    this.cookieSettings = {
      secure:
        config.get('COOKIE_SECURE', { infer: true }) ??
        config.get('NODE_ENV', { infer: true }) === 'production',
      accessMaxAgeMs: config.get('JWT_ACCESS_TTL_SECONDS', { infer: true }) * 1000,
      refreshMaxAgeMs: config.get('REFRESH_TTL_SECONDS', { infer: true }) * 1000,
    };
    this.adminEmails = config.get('ADMIN_EMAILS', { infer: true });
  }

  /**
   * A new account for someone another provider vouched for (Google, ADR 0028): the address is
   * confirmed already, so the account is open at once (an invite's follow happens now), and
   * there is no password until the member sets one. The username is made from the address and
   * can be changed like any other.
   */
  async registerVerified(input: {
    email: string;
    name: string;
    inviteCode?: string;
  }): Promise<string> {
    const invitedById = await this.invites.inviterOf(input.inviteCode);
    const created = await this.prisma.user.create({
      data: {
        email: input.email,
        username: await this.freeUsername(input.email),
        name: input.name,
        passwordHash: null,
        emailVerifiedAt: new Date(),
        invitedById,
      },
      select: { id: true },
    });
    await this.events.emitAsync(UserRegisteredEvent.EVENT, new UserRegisteredEvent(created.id));
    await this.opened(created.id);
    this.logger.log({ userId: created.id }, 'Account created through a provider');
    return created.id;
  }

  /**
   * A username nobody has, from the part of an address before the @: what the rules allow of
   * it, and a number behind it when it is taken.
   */
  private async freeUsername(email: string): Promise<string> {
    const local = (email.split('@')[0] ?? '').toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    const base = local
      .replace(/^_+|_+$/g, '')
      .slice(0, 24)
      .padEnd(3, '_');
    const taken = new Set(
      (
        await this.prisma.user.findMany({
          where: { username: { startsWith: base } },
          select: { username: true },
        })
      ).map((row) => row.username),
    );
    if (!taken.has(base)) return base;
    for (let suffix = 2; ; suffix += 1) {
      const candidate = `${base}_${suffix}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  /** The account starts unverified: the session works, but only for the verification routes. */
  async register(input: RegisterData, meta: RequestMeta): Promise<AuthResult> {
    await this.assertHuman(input.captchaToken, meta.ip);
    await this.users.assertAvailable({ email: input.email, username: input.username });
    const passwordHash = await hashPassword(input.password);
    const invitedById = await this.invites.inviterOf(input.inviteCode);
    if (input.avatarPreset) await this.users.assertPreset(null, 'avatar', input.avatarPreset);
    const created = await this.prisma.user.create({
      data: {
        email: input.email,
        username: input.username,
        name: input.name,
        passwordHash,
        invitedById,
        avatarPreset: input.avatarPreset ?? null,
      },
      select: { id: true, email: true, name: true },
    });
    await this.events.emitAsync(UserRegisteredEvent.EVENT, new UserRegisteredEvent(created.id));
    // A brand-new account has had no mail yet, so the per-account limit never refuses this one.
    const token = await this.emailTokens.issue(created.id, 'verify_email');
    if (token) {
      // The account exists either way: a mail that cannot be sent is a warning in the log and
      // "Send the email again" in the waiting room, not a 500 that a retry turns into 409.
      try {
        await this.email.sendVerification(created, token);
      } catch (error) {
        this.logger.warn(
          { err: error, userId: created.id },
          'Could not send the verification mail',
        );
      }
    }
    return this.session(created.id, meta);
  }

  async login(input: LoginData, meta: RequestMeta): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: {
        id: true,
        email: true,
        emailVerifiedAt: true,
        passwordHash: true,
        role: true,
        suspendedAt: true,
      },
    });
    // Always run a verification so response time does not reveal whether the email exists.
    const valid = await verifyPassword(
      user?.passwordHash ?? (await dummyPasswordHash()),
      input.password,
    );
    if (!user || !valid) throw unauthorized('Invalid email or password');
    return this.admit(user, meta);
  }

  /**
   * A session for a member who proved who they are without the password (a passkey, ADR 0027).
   * The same door as the password's: a suspended account stays shut, a listed admin is one.
   */
  async signInAs(userId: string, meta: RequestMeta): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, emailVerifiedAt: true, role: true, suspendedAt: true },
    });
    if (!user) throw unauthorized('This account no longer exists');
    return this.admit(user, meta);
  }

  /** What every sign-in does once the member is known. */
  private async admit(
    user: {
      id: string;
      email: string;
      emailVerifiedAt: Date | null;
      role: 'member' | 'admin';
      suspendedAt: Date | null;
    },
    meta: RequestMeta,
  ): Promise<AuthResult> {
    if (user.suspendedAt) throw suspended();
    // A listed address that registered or was confirmed after the last start becomes an admin
    // here, and only once it is confirmed (audit 2026-12-18): typing an address into the
    // registration form proves nothing about its inbox.
    const role = listedRole(this.adminEmails, user);
    if (role !== null && role !== user.role) {
      await this.prisma.user.update({ where: { id: user.id }, data: { role } });
      this.logger.log({ userId: user.id, role }, 'Role set at sign-in (ADMIN_EMAILS)');
    }
    return this.session(user.id, meta);
  }

  async refresh(rawRefreshToken: string | undefined, meta: RequestMeta): Promise<AuthResult> {
    if (!rawRefreshToken) throw unauthorized('No refresh token');
    const rotated = await this.refreshTokens.rotate(rawRefreshToken, meta);
    await this.assertNotSuspended(rotated.userId);
    const user = await this.users.findPrivateById(rotated.userId);
    if (!user) throw unauthorized('This account no longer exists');
    return {
      user,
      tokens: {
        accessToken: await this.signAccessToken(user, rotated.signInId),
        refreshToken: rotated.raw,
        refreshExpiresAt: rotated.expiresAt,
      },
    };
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (rawRefreshToken) await this.refreshTokens.revoke(rawRefreshToken);
  }

  logoutAll(userId: string): Promise<void> {
    return this.refreshTokens.revokeAll(userId);
  }

  /** Verifies the current password, stores the new hash and ends every other session. */
  async changePassword(
    userId: string,
    input: ChangePasswordData,
    rawRefreshToken: string | undefined,
  ): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { passwordHash: true },
    });
    await assertPassword(user.passwordHash, input.currentPassword, 'currentPassword');
    // A change of address asked for with the old password goes with it: the notice to the old
    // address tells the owner that a new password cancels the request.
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await hashPassword(input.newPassword), pendingEmail: null },
    });
    // Nothing mailed earlier may still act on the account: a reset link would change the
    // password again, a confirmation link would sign a browser in (review L1), and the link of
    // a pending change would move the account to another address.
    await this.emailTokens.voidAll(userId, 'password_reset', 'verify_email', 'change_email');
    await this.refreshTokens.revokeOthers(userId, rawRefreshToken);
    this.notifyPasswordChanged(userId);
  }

  /**
   * The mailed link proves the inbox and opens the account. It signs in only a browser that
   * already holds a session of that same account (normally the one that registered), which
   * gets a new access token that says "verified". Anyone else's browser following the link
   * gets null: whoever registered an address they do not own could otherwise plant a link that
   * signs the owner into the stranger's account (or sign a victim into their own).
   */
  async verifyEmail(
    rawToken: string,
    rawRefreshToken: string | undefined,
  ): Promise<VerifiedSession | null> {
    const { userId } = await this.emailTokens.consume(rawToken, 'verify_email');
    const confirmed = await this.prisma.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    });
    // An address confirmed some other way (a password reset) leaves its old link spent but
    // with nothing to do; such a link must not become a way in (review L1).
    if (confirmed.count === 0) return null;
    await this.opened(userId);
    const signInId = rawRefreshToken
      ? await this.refreshTokens.liveSignIn(rawRefreshToken, userId)
      : null;
    // A suspension ends every session, so there should be none to continue; asked all the same,
    // so that this door never depends on another one being shut.
    if (!signInId || (await this.isSuspended(userId))) return null;
    const user = await this.users.getPrivateById(userId);
    return { user, accessToken: await this.signAccessToken(user, signInId) };
  }

  /** A fresh link for a signed-in member who is still waiting; a no-op once verified. */
  async resendVerification(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, email: true, name: true, emailVerifiedAt: true },
    });
    if (user.emailVerifiedAt !== null) return;
    const token = await this.emailTokens.issue(user.id, 'verify_email');
    if (!token) throw tooManyRequests('Enough emails were sent for now. Try again later.');
    await this.email.sendVerification(user, token);
  }

  /**
   * Answered the same way for every address. The mail goes out without being awaited so the
   * response time does not say whether the address belongs to an account, and nothing is
   * sent once the account had its share of reset mails (EMAIL_TOKEN_POLICY).
   */
  async forgotPassword(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true },
    });
    if (!user) return;
    void this.emailTokens
      .issue(user.id, 'password_reset')
      .then((token) => {
        if (token) return this.email.sendPasswordReset(user, token);
        this.logger.log({ userId: user.id }, 'Password reset mail skipped (limit reached)');
        return undefined;
      })
      .catch((error: unknown) =>
        this.logger.warn({ err: error, userId: user.id }, 'Could not send the password reset mail'),
      );
  }

  /**
   * Sets the new password, counts the address as verified (the link proved it), voids the
   * other mailed links, drops a change of address that was waiting, ends every existing session
   * and signs in the browser that completed the form. The sign-in is the ordinary one
   * (`signInAs`): a suspended member has a new password afterwards and still no session, because
   * the reset may be how an owner takes the account back from whoever got it suspended, while the
   * suspension is the admins' to lift.
   */
  async resetPassword(
    rawToken: string,
    newPassword: string,
    meta: RequestMeta,
  ): Promise<AuthResult> {
    const { userId } = await this.emailTokens.consume(rawToken, 'password_reset');
    const passwordHash = await hashPassword(newPassword);
    const [, , confirmed] = await this.prisma.$transaction([
      // The same for a Google account connected to it (ADR 0028). Asked before the new hash is
      // written: an account that had no password is one Google made, the owner is setting
      // their first one, and its Google account is theirs to keep.
      this.prisma.identity.deleteMany({ where: { userId, user: { passwordHash: { not: null } } } }),
      // Whoever asked to move the account to another address did it with the old password.
      this.prisma.user.update({
        where: { id: userId },
        data: { passwordHash, pendingEmail: null },
      }),
      this.prisma.user.updateMany({
        where: { id: userId, emailVerifiedAt: null },
        data: { emailVerifiedAt: new Date() },
      }),
      // A reset is how an owner takes an account back: whoever added a passkey meanwhile must
      // not keep a way in (ADR 0027). The owner adds theirs again.
      this.prisma.passkey.deleteMany({ where: { userId } }),
    ]);
    if (confirmed.count === 1) await this.opened(userId);
    await this.emailTokens.voidAll(userId, 'password_reset', 'verify_email', 'change_email');
    await this.refreshTokens.revokeAll(userId);
    this.notifyPasswordChanged(userId);
    return this.signInAs(userId, meta);
  }

  /** The caller's profile for GET /auth/me; a token for a deleted account is treated as no session. */
  async me(userId: string): Promise<UserPrivate> {
    const user = await this.users.findPrivateById(userId);
    if (!user) throw unauthorized('This account no longer exists');
    await this.assertNotSuspended(userId);
    return user;
  }

  /** A suspension ends the session wherever it is checked: sign-in, refresh and `me` (ADR 0016). */
  private async assertNotSuspended(userId: string): Promise<void> {
    if (await this.isSuspended(userId)) throw suspended();
  }

  private async isSuspended(userId: string): Promise<boolean> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { suspendedAt: true },
    });
    return row?.suspendedAt != null;
  }

  /**
   * The bot check comes first, before anything is looked up or created. A check that cannot
   * be made refuses the registration: an outage must not open the door (ADR 0012).
   */
  private async assertHuman(token: string | undefined, ip: string | undefined): Promise<void> {
    let human: boolean;
    try {
      human = await this.captcha.verify(token, ip);
    } catch (error) {
      if (!(error instanceof CaptchaUnavailableError)) throw error;
      this.logger.warn({ err: error }, 'Bot check unavailable; registration refused');
      throw serviceUnavailable(
        'The bot check is not available right now. Please try again in a moment.',
        'CAPTCHA_UNAVAILABLE',
      );
    }
    if (!human) throw validationError({ captchaToken: 'Please complete the bot check' });
  }

  /**
   * Settings → Email (ADR 0010 amendment): the password proves the owner asked, the new
   * address must be free, the link goes to the new address and a notice to the old one.
   * Nothing changes until the link is opened. Open to unverified sessions: a mistyped
   * address is exactly their case.
   */
  async requestEmailChange(userId: string, input: ChangeEmailData): Promise<UserPrivate> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, name: true, passwordHash: true },
    });
    await assertPassword(user.passwordHash, input.password, 'password');
    if (input.newEmail === user.email) {
      throw validationError({ newEmail: 'That is already your address' });
    }
    await this.assertNewEmailFree(input.newEmail, userId);
    // The link before the pending address: a request refused at the hourly cap changes nothing,
    // so no link mailed earlier is left pointing at a pending address it was not sent to.
    const token = await this.changeEmailLink(userId, input.newEmail);
    await this.prisma.user.update({
      where: { id: userId },
      data: { pendingEmail: input.newEmail },
    });
    await this.mailEmailChange(userId, user, input.newEmail, token, { notice: true });
    this.logger.log({ userId }, 'Email change requested');
    return this.users.getPrivateById(userId);
  }

  async resendEmailChange(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, name: true, pendingEmail: true },
    });
    if (!user.pendingEmail) throw badRequest('No change of address is pending');
    const token = await this.changeEmailLink(userId, user.pendingEmail);
    await this.mailEmailChange(userId, user, user.pendingEmail, token, { notice: false });
  }

  async cancelEmailChange(userId: string): Promise<UserPrivate> {
    await this.prisma.user.update({ where: { id: userId }, data: { pendingEmail: null } });
    await this.emailTokens.voidAll(userId, 'change_email');
    return this.users.getPrivateById(userId);
  }

  /**
   * The link from the new address: the swap, after checking the address is still free (it
   * may have been taken since the request; the request is then dropped). The new address is
   * confirmed by the link itself, so the account opens if it was still waiting.
   */
  async confirmEmailChange(rawToken: string): Promise<ConfirmEmailChangeResponse> {
    const { userId, sentTo } = await this.emailTokens.consume(rawToken, 'change_email');
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, name: true, pendingEmail: true, emailVerifiedAt: true, role: true },
    });
    // A link proves its own inbox and no other: it confirms the address it was mailed to, and
    // only while that address is still the one waiting (audit 2026-12-18). A change asked for
    // since, or a link from before the address was kept with it, confirms nothing.
    if (!user.pendingEmail || user.pendingEmail !== sentTo) {
      throw badRequest(INVALID_LINK, { token: INVALID_LINK });
    }
    const newEmail = user.pendingEmail;
    try {
      await this.assertNewEmailFree(newEmail, userId);
    } catch (error) {
      await this.prisma.user.update({ where: { id: userId }, data: { pendingEmail: null } });
      throw error;
    }
    const now = new Date();
    // The role follows the address: an admin by ADMIN_EMAILS who moves to an address the list
    // does not name is a member from here on, not at the next start (audit 2026-12-18).
    const role = listedRole(this.adminEmails, { email: newEmail, emailVerifiedAt: now });
    await this.prisma.user.update({
      where: { id: userId },
      data: { email: newEmail, pendingEmail: null, emailVerifiedAt: now, ...(role && { role }) },
    });
    if (role !== null && role !== user.role) {
      this.logger.log({ userId, role }, 'Role set with the new address (ADMIN_EMAILS)');
    }
    // What was mailed to the address the account just left must not act on it any more: a reset
    // link there would hand the account to whoever reads that inbox.
    await this.emailTokens.voidAll(userId, 'change_email', 'password_reset', 'verify_email');
    if (user.emailVerifiedAt === null) await this.opened(userId);
    void this.email
      .sendEmailChanged({ email: user.email, name: user.name }, newEmail)
      .catch((error: unknown) =>
        this.logger.warn({ err: error, userId }, 'Could not send the email-changed notice'),
      );
    this.logger.log({ userId }, 'Email address changed');
    return { email: newEmail };
  }

  /** `UsersService.assertAvailable`, keyed to the form's field. */
  private async assertNewEmailFree(newEmail: string, userId: string): Promise<void> {
    const clash = await this.prisma.user.findFirst({
      where: { email: newEmail, NOT: { id: userId } },
      select: { id: true },
    });
    if (!clash) return;
    const message = 'An account with this email already exists';
    throw conflict(message, { newEmail: message });
  }

  /** A change-of-address link good for `newEmail` alone, or the 429 once the hour's are used. */
  private async changeEmailLink(userId: string, newEmail: string): Promise<string> {
    const token = await this.emailTokens.issue(userId, 'change_email', new Date(), newEmail);
    if (!token) throw tooManyRequests('Enough emails were sent for now. Try again later.');
    return token;
  }

  private async mailEmailChange(
    userId: string,
    user: { email: string; name: string },
    newEmail: string,
    token: string,
    options: { notice: boolean },
  ): Promise<void> {
    await this.email.sendEmailChangeConfirm({ email: newEmail, name: user.name }, token);
    if (!options.notice) return;
    void this.email
      .sendEmailChangeNotice({ email: user.email, name: user.name }, newEmail)
      .catch((error: unknown) =>
        this.logger.warn({ err: error, userId }, 'Could not send the email-change notice'),
      );
  }

  /** The member's live sessions, the caller's own marked (ADR 0010 amendment). */
  async sessions(userId: string, currentRaw: string | undefined): Promise<Session[]> {
    const rows = await this.refreshTokens.listFor(userId, currentRaw);
    return rows.map((row) => {
      const agent = describeUserAgent(row.userAgent);
      return {
        id: row.id,
        browser: agent.browser,
        os: agent.os,
        ip: maskIp(row.ip),
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt.toISOString(),
        current: row.current,
      };
    });
  }

  /** Ends one session, at once: the device's next request is refused, its sockets are cut. */
  async endSession(userId: string, sessionId: string): Promise<void> {
    if (!(await this.refreshTokens.revokeOne(userId, sessionId))) {
      throw notFound('Session not found');
    }
  }

  private async session(userId: string, meta: RequestMeta): Promise<AuthResult> {
    const user = await this.users.getPrivateById(userId);
    const refresh = await this.refreshTokens.issue(userId, meta);
    const accessToken = await this.signAccessToken(user, refresh.signInId);
    return {
      user,
      tokens: { accessToken, refreshToken: refresh.raw, refreshExpiresAt: refresh.expiresAt },
    };
  }

  /** The first confirmed address opens the account: an invite's follow happens now (F1). */
  private async opened(userId: string): Promise<void> {
    await this.events.emitAsync(UserVerifiedEvent.EVENT, new UserVerifiedEvent(userId));
  }

  /** Not awaited: the change is done whether or not the notice can be delivered. */
  private notifyPasswordChanged(userId: string): void {
    void this.prisma.user
      .findUniqueOrThrow({ where: { id: userId }, select: { email: true, name: true } })
      .then((user) => this.email.sendPasswordChanged(user))
      .catch((error: unknown) =>
        this.logger.warn({ err: error, userId }, 'Could not send the password change notice'),
      );
  }

  /** `ev` and `role` travel in the token so the guards need no lookup; `sid` names the sign-in. */
  private signAccessToken(
    user: Pick<UserPrivate, 'id' | 'emailVerifiedAt' | 'role'>,
    signInId: string,
  ): Promise<string> {
    return this.accessTokens.sign({
      sub: user.id,
      ev: user.emailVerifiedAt !== null,
      role: user.role,
      sid: signInId,
    });
  }
}
