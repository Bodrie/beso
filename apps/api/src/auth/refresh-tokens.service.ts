import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { unauthorized } from '../common/errors.js';
import type { Env } from '../config/env.js';
import { SessionsEndedEvent, SessionsRevokedEvent } from '../events/auth.events.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { RequestMeta } from './auth.types.js';

/** `signInId`: the sign-in the token descends from, the access token's `sid` (ADR 0022). */
export type IssuedRefreshToken = { raw: string; expiresAt: Date; signInId: string };

export type SessionRow = {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  current: boolean;
};

type Writer = Pick<PrismaService, 'refreshToken'> | Prisma.TransactionClient;

/**
 * How long a rotated token may come back as a retry (audit 2026-12-18, ADR 0033): the refresh
 * went through but its answer, the new cookie, never reached the browser, which then presents
 * the old token again. Only while the token it was rotated into was never used.
 */
export const REFRESH_RETRY_GRACE_MS = 60_000;

const ROTATION_SELECT = {
  id: true,
  userId: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
  signInId: true,
  replacedById: true,
} satisfies Prisma.RefreshTokenSelect;
type RotationRow = Prisma.RefreshTokenGetPayload<{ select: typeof ROTATION_SELECT }>;

type Rotation =
  | { outcome: 'rotated'; userId: string; issued: IssuedRefreshToken }
  | { outcome: 'invalid' | 'expired' }
  | { outcome: 'reused'; userId: string };

/**
 * Opaque, single-use refresh tokens. Only a SHA-256 hash is stored. Rotation
 * claims the old token and issues the new one in one transaction (so a sign-in
 * that is open always has a live row, which is what `SignInsService` asks); presenting
 * an already-rotated token is treated as theft and revokes every session of
 * that user, unless it is the retry of a rotation whose answer was lost
 * (`REFRESH_RETRY_GRACE_MS`). `revokedAt` therefore means "rotated" and nothing else: every
 * other way a session ends (logout, password change or reset, sign out
 * everywhere, ending one session, the theft response itself) deletes the rows of the sessions
 * it ends, the rotated ones included, so a token from an ended session replayed later is merely
 * invalid and can never be used to log the owner out of the sessions that are still meant to
 * work. A rotation takes the member's row `FOR SHARE` and every ending `FOR NO KEY UPDATE`
 * (`lockMember`): an ending waits for the rotations under way and deletes what they wrote, and
 * a rotation that comes after finds its row gone (audit 2026-12-18).
 */
@Injectable()
export class RefreshTokensService {
  private readonly ttlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs = config.get('REFRESH_TTL_SECONDS', { infer: true }) * 1000;
  }

  hash(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  async issue(userId: string, meta: RequestMeta): Promise<IssuedRefreshToken> {
    const { id: _id, ...issued } = await this.issueWith(this.prisma, userId, meta);
    return issued;
  }

  async rotate(raw: string, meta: RequestMeta): Promise<IssuedRefreshToken & { userId: string }> {
    const hash = this.hash(raw);
    const now = new Date();
    const rotation = await this.prisma.$transaction(async (tx): Promise<Rotation> => {
      const presented = await tx.refreshToken.findUnique({
        where: { tokenHash: hash },
        select: ROTATION_SELECT,
      });
      if (!presented) return { outcome: 'invalid' };
      await this.lockMember(tx, presented.userId, 'rotate');
      if (presented.revokedAt === null && presented.expiresAt <= now) return { outcome: 'expired' };
      const issued = await this.claim(tx, presented, meta, now);
      if (issued) return { outcome: 'rotated', userId: presented.userId, issued };

      // Not claimed: rotated already (now or before), or deleted by an ending we waited for.
      const token = await tx.refreshToken.findUnique({
        where: { id: presented.id },
        select: ROTATION_SELECT,
      });
      if (!token?.revokedAt) return { outcome: 'invalid' };
      // A retry: rotated within the minute into a token that was never used. The chain goes on
      // from that one, which is rotated in its place: if it was not lost but stolen from, its
      // holder presents it later and that is reuse, which ends everything as ever.
      const replacement =
        token.replacedById !== null &&
        now.getTime() - token.revokedAt.getTime() < REFRESH_RETRY_GRACE_MS
          ? await tx.refreshToken.findUnique({
              where: { id: token.replacedById },
              select: ROTATION_SELECT,
            })
          : null;
      const retried =
        replacement && replacement.revokedAt === null && replacement.expiresAt > now
          ? await this.claim(tx, replacement, meta, now)
          : null;
      return retried
        ? { outcome: 'rotated', userId: token.userId, issued: retried }
        : { outcome: 'reused', userId: token.userId };
    });

    switch (rotation.outcome) {
      case 'rotated':
        return { userId: rotation.userId, ...rotation.issued };
      case 'invalid':
        throw unauthorized('Invalid refresh token');
      case 'expired':
        throw unauthorized('Refresh token expired');
      case 'reused':
        await this.revokeAll(rotation.userId);
        throw unauthorized('Refresh token was already used; all sessions have been revoked');
    }
  }

  /**
   * Claims a live token and issues its successor, which is the same session: it keeps when the
   * session started and its sign-in, and notes this use. Null when the token was claimed first.
   */
  private async claim(
    tx: Prisma.TransactionClient,
    token: RotationRow,
    meta: RequestMeta,
    now: Date,
  ): Promise<IssuedRefreshToken | null> {
    const claimed = await tx.refreshToken.updateMany({
      where: { id: token.id, revokedAt: null },
      data: { revokedAt: now },
    });
    if (claimed.count !== 1) return null;
    const { id, ...issued } = await this.issueWith(
      tx,
      token.userId,
      meta,
      token.createdAt,
      token.signInId,
    );
    await tx.refreshToken.update({ where: { id: token.id }, data: { replacedById: id } });
    return issued;
  }

  /** The sign-in of `raw` when it is a live (unrotated, unexpired) refresh token of `userId`. */
  async liveSignIn(raw: string, userId: string): Promise<string | null> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.hash(raw) },
      select: { userId: true, expiresAt: true, revokedAt: true, signInId: true },
    });
    return row?.userId === userId && row.revokedAt === null && row.expiresAt > new Date()
      ? row.signInId
      : null;
  }

  /**
   * Logout: the session ceases to exist, its whole chain with it. The rotated tokens it left
   * behind went too late before (audit 2026-12-18): one replayed after the logout was reuse,
   * which ended every other session of the member.
   */
  async revoke(raw: string): Promise<void> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.hash(raw) },
      select: { userId: true, signInId: true },
    });
    if (!row) return;
    await this.endSessions(row.userId, { signInId: row.signInId });
    await this.ended(row.userId);
  }

  /**
   * Password change: every other session ends, the caller's stays. Rows are deleted, rotated
   * ones included, so nothing the other devices still hold can trigger reuse detection; their
   * access tokens are refused from then on and their sockets cut (ADR 0031).
   */
  async revokeOthers(userId: string, keepRaw: string | undefined): Promise<void> {
    await this.endSessions(
      userId,
      keepRaw === undefined ? {} : { tokenHash: { not: this.hash(keepRaw) } },
    );
    await this.ended(userId);
  }

  /** Sign out everywhere, password reset and the theft response: every session ends, sockets too. */
  async revokeAll(userId: string): Promise<void> {
    await this.endSessions(userId, {});
    await this.events.emitAsync(SessionsRevokedEvent.EVENT, new SessionsRevokedEvent(userId));
    await this.ended(userId);
  }

  /**
   * Housekeeping (JobsService). `issueWith` already drops a user's expired tokens when they
   * sign in; this catches the sessions that simply never came back. Rotated tokens stay until
   * they expire: reuse detection needs them. Returns the count.
   */
  async deleteExpired(now: Date): Promise<number> {
    const { count } = await this.prisma.refreshToken.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    return count;
  }

  /**
   * The live sessions (ADR 0010 amendment): one row per device, since a rotated token is
   * revoked and its successor carries the session's start. `current` is the caller's own. A
   * session's `id` is its sign-in (ADR 0031): the row's own id changes with every rotation, so
   * a list read a while ago would name a token the device no longer holds.
   */
  async listFor(userId: string, currentRaw: string | undefined): Promise<SessionRow[]> {
    const rows = await this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: {
        signInId: true,
        tokenHash: true,
        userAgent: true,
        ip: true,
        createdAt: true,
        lastUsedAt: true,
      },
      orderBy: [{ lastUsedAt: 'desc' }, { id: 'desc' }],
    });
    const currentHash = currentRaw === undefined ? null : this.hash(currentRaw);
    return rows.map((row) => ({
      id: row.signInId,
      userAgent: row.userAgent,
      ip: row.ip,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      current: row.tokenHash === currentHash,
    }));
  }

  /**
   * Ends one session of the member, named by its sign-in: every token of that chain goes, the
   * rotated ones included, so nothing the device still holds can trigger reuse detection. With
   * the rows gone its access token is refused from the next request on and its sockets are cut
   * (ADR 0031). False when the member has no such session.
   */
  async revokeOne(userId: string, signInId: string): Promise<boolean> {
    if ((await this.endSessions(userId, { signInId })) === 0) return false;
    await this.ended(userId);
    return true;
  }

  /** Deletes the member's rows that `where` picks, once no rotation of theirs is under way. */
  private async endSessions(userId: string, where: Prisma.RefreshTokenWhereInput): Promise<number> {
    const { count } = await this.prisma.$transaction(async (tx) => {
      await this.lockMember(tx, userId, 'end');
      return tx.refreshToken.deleteMany({ where: { ...where, userId } });
    });
    return count;
  }

  /**
   * Rotations share the member's row; an ending takes it for itself. Without it, sign out
   * everywhere (or a password change, or ending one session) could delete the rows while a
   * rotation was inserting its new one, which the delete did not see: that session lived on.
   */
  private async lockMember(
    tx: Prisma.TransactionClient,
    userId: string,
    purpose: 'rotate' | 'end',
  ): Promise<void> {
    await (purpose === 'rotate'
      ? tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR SHARE`
      : tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`);
  }

  private async ended(userId: string): Promise<void> {
    await this.events.emitAsync(SessionsEndedEvent.EVENT, new SessionsEndedEvent(userId));
  }

  private async issueWith(
    writer: Writer,
    userId: string,
    meta: RequestMeta,
    startedAt = new Date(),
    signInId?: string,
  ): Promise<IssuedRefreshToken & { id: string }> {
    const raw = randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.ttlMs);
    const created = await writer.refreshToken.create({
      data: {
        userId,
        tokenHash: this.hash(raw),
        expiresAt,
        userAgent: meta.userAgent,
        ip: meta.ip,
        createdAt: startedAt,
        lastUsedAt: now,
        // A new sign-in gets a new id (the column's default); a rotation passes its own on.
        ...(signInId === undefined ? {} : { signInId }),
      },
      select: { id: true, signInId: true },
    });
    await writer.refreshToken.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
    return { id: created.id, raw, expiresAt, signInId: created.signInId };
  }
}
