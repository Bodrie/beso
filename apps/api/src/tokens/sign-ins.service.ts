import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** A refresh token that still opens a session: neither rotated away nor past its time. */
const live = (now: Date) =>
  ({ revokedAt: null, expiresAt: { gt: now } }) satisfies Prisma.RefreshTokenWhereInput;

/**
 * Which sign-ins are still open (ADR 0031). A sign-in is the chain of refresh tokens that one
 * signing in started (`refresh_tokens.sign_in_id`, the access token's `sid`), and it is open
 * while that chain has a live token: the row the sessions list shows. Every way a session ends
 * deletes its rows, so asking here is what makes an access token end with its session instead
 * of fifteen minutes later.
 */
@Injectable()
export class SignInsService {
  constructor(private readonly prisma: PrismaService) {}

  async isOpen(signInId: string, now = new Date()): Promise<boolean> {
    const row = await this.prisma.refreshToken.findFirst({
      where: { signInId, ...live(now) },
      select: { id: true },
    });
    return row !== null;
  }

  /** The open sign-ins of a member, for whoever holds several of their connections at once. */
  async openOf(userId: string, now = new Date()): Promise<Set<string>> {
    const rows = await this.prisma.refreshToken.findMany({
      where: { userId, ...live(now) },
      select: { signInId: true },
    });
    return new Set(rows.map((row) => row.signInId));
  }
}
