import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { type DeepMockProxy, mockDeep } from 'vitest-mock-extended';
import type { Env } from '../config/env.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { REFRESH_RETRY_GRACE_MS, RefreshTokensService } from './refresh-tokens.service.js';

const config = { get: () => 7 * 24 * 60 * 60 } as unknown as ConfigService<Env, true>;
const meta = { userAgent: 'vitest', ip: '127.0.0.1' };
const stored = {
  id: 'token-1',
  userId: 'user-1',
  expiresAt: new Date(Date.now() + 60_000),
  revokedAt: null as Date | null,
  createdAt: new Date(Date.now() - 3_600_000),
  signInId: 'sign-in-1',
  replacedById: null as string | null,
};
/** `token-1` as it reads once rotated into `token-2` some time ago. */
const rotated = (agoMs: number) => ({
  ...stored,
  revokedAt: new Date(Date.now() - agoMs),
  replacedById: 'token-2',
});
const replacement = { ...stored, id: 'token-2' };

describe('RefreshTokensService', () => {
  let prisma: DeepMockProxy<PrismaService>;
  let service: RefreshTokensService;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    service = new RefreshTokensService(prisma, mockDeep<EventEmitter2>(), config);
    prisma.$transaction.mockImplementation(async (fn) =>
      typeof fn === 'function' ? fn(prisma) : Promise.all(fn),
    );
    prisma.refreshToken.create.mockResolvedValue({ id: 'token-3', signInId: 'sign-in-1' } as never);
    prisma.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
  });

  it('stores only a hash of the issued token', async () => {
    const issued = await service.issue('user-1', meta);

    const call = prisma.refreshToken.create.mock.calls[0]?.[0];
    expect(call?.data).toMatchObject({
      userId: 'user-1',
      tokenHash: service.hash(issued.raw),
      userAgent: 'vitest',
    });
    expect(call?.data).not.toMatchObject({ tokenHash: issued.raw });
    expect(issued.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('rotates a valid token: claims the old one, issues a new one and remembers which', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(stored as never);

    const result = await service.rotate('old-raw', meta);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'token-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.refreshToken.create.mock.calls[0]?.[0].data).toMatchObject({
      signInId: 'sign-in-1',
      createdAt: stored.createdAt,
    });
    expect(prisma.refreshToken.update).toHaveBeenCalledWith({
      where: { id: 'token-1' },
      data: { replacedById: 'token-3' },
    });
    expect(result).toMatchObject({ userId: 'user-1', signInId: 'sign-in-1' });
    expect(result.raw).not.toBe('old-raw');
  });

  it('revokes every session when a token rotated long ago is presented again', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      rotated(REFRESH_RETRY_GRACE_MS + 1000) as never,
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.rotate('old-raw', meta)).rejects.toBeInstanceOf(UnauthorizedException);
    // Deleted, not marked: a replay of any of these later is merely invalid.
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('takes a token rotated a moment ago into one never used as a retry: that one is rotated instead', async () => {
    // Its answer was lost, or a second request with the same cookie came in just after.
    prisma.refreshToken.findUnique
      .mockResolvedValueOnce(rotated(1000) as never)
      .mockResolvedValueOnce(rotated(1000) as never)
      .mockResolvedValueOnce(replacement as never);
    prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await service.rotate('old-raw', meta);

    expect(prisma.refreshToken.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'token-2', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.refreshToken.update).toHaveBeenCalledWith({
      where: { id: 'token-2' },
      data: { replacedById: 'token-3' },
    });
    expect(result.userId).toBe('user-1');
    expect(prisma.refreshToken.deleteMany).not.toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });
  });

  it('is reuse after all when the replacement was used', async () => {
    prisma.refreshToken.findUnique
      .mockResolvedValueOnce(rotated(1000) as never)
      .mockResolvedValueOnce(rotated(1000) as never)
      .mockResolvedValueOnce({ ...replacement, revokedAt: new Date() } as never);
    prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.rotate('old-raw', meta)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('calls a token deleted while it waited merely invalid, and ends nothing else', async () => {
    // A logout or "sign out everywhere" committed first; the rotation waited for it.
    prisma.refreshToken.findUnique
      .mockResolvedValueOnce(stored as never)
      .mockResolvedValueOnce(null);
    prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.rotate('old-raw', meta)).rejects.toThrow('Invalid refresh token');
    expect(prisma.refreshToken.deleteMany).not.toHaveBeenCalled();
  });

  it('ends a session with its whole chain at logout, the rotated tokens included', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: 'user-1',
      signInId: 'sign-in-1',
    } as never);

    await service.revoke('current-raw');

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { signInId: 'sign-in-1', userId: 'user-1' },
    });
  });

  it('ends the other sessions by deleting their rows and keeps the caller', async () => {
    await service.revokeOthers('user-1', 'current-raw');

    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', tokenHash: { not: service.hash('current-raw') } },
    });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('rejects unknown and expired tokens', async () => {
    prisma.refreshToken.findUnique.mockResolvedValueOnce(null);
    await expect(service.rotate('missing', meta)).rejects.toBeInstanceOf(UnauthorizedException);

    prisma.refreshToken.findUnique.mockResolvedValueOnce({
      ...stored,
      expiresAt: new Date(Date.now() - 1),
    } as never);
    await expect(service.rotate('expired', meta)).rejects.toThrow('Refresh token expired');
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });
});
