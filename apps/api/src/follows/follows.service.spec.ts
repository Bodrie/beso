import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { type DeepMockProxy, mockDeep } from 'vitest-mock-extended';
import type { VisibilityService } from '../moderation/visibility.service.js';
import type { AssetsService } from '../assets/assets.service.js';
import {
  FollowRequestEndedEvent,
  FollowRequestedEvent,
  UserFollowedEvent,
  UserUnfollowedEvent,
} from '../events/user.events.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { UsersService } from '../users/users.service.js';
import { FollowsService } from './follows.service.js';

const assets = { base: 'http://assets.local' } as unknown as AssetsService;

describe('FollowsService', () => {
  let prisma: DeepMockProxy<PrismaService>;
  let users: DeepMockProxy<UsersService>;
  let events: DeepMockProxy<EventEmitter2>;
  let service: FollowsService;

  /** The member being followed, as `follow` reads them. */
  const target = (isPrivate: boolean, followed = false) =>
    prisma.user.findUnique.mockResolvedValue({
      isPrivate,
      followers: followed ? [{ followerId: 'me' }] : [],
    } as never);

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    users = mockDeep<UsersService>();
    events = mockDeep<EventEmitter2>();
    service = new FollowsService(prisma, users, events, assets, mockDeep<VisibilityService>());
    users.assertExists.mockResolvedValue(undefined);
    target(false);
  });

  it('rejects following yourself before touching the database', async () => {
    await expect(service.follow('me', 'me')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.follow.createMany).not.toHaveBeenCalled();
  });

  it('404s on unknown users', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.follow('me', 'ghost')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('emits an event only when a new follow row was created', async () => {
    prisma.follow.createMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(service.follow('me', 'them')).resolves.toEqual({
      following: true,
      requested: false,
    });
    await service.follow('me', 'them');

    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      UserFollowedEvent.EVENT,
      new UserFollowedEvent('me', 'them'),
    );
  });

  it('asks a private account instead of following it, once (ADR 0025)', async () => {
    target(true);
    prisma.followRequest.createMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(service.follow('me', 'them')).resolves.toEqual({
      following: false,
      requested: true,
    });
    await service.follow('me', 'them');

    expect(prisma.follow.createMany).not.toHaveBeenCalled();
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      FollowRequestedEvent.EVENT,
      new FollowRequestedEvent('me', 'them'),
    );
  });

  it('follows a private account at once through its own invite, and leaves a follower one', async () => {
    target(true);
    prisma.follow.createMany.mockResolvedValue({ count: 1 });
    await expect(service.follow('me', 'them', { viaInvite: true })).resolves.toEqual({
      following: true,
      requested: false,
    });
    expect(prisma.followRequest.createMany).not.toHaveBeenCalled();
    expect(events.emitAsync).toHaveBeenCalledWith(
      UserFollowedEvent.EVENT,
      new UserFollowedEvent('me', 'them', true),
    );

    // Already a follower: nothing is written and nobody is asked again.
    prisma.follow.createMany.mockClear();
    target(true, true);
    await expect(service.follow('me', 'them')).resolves.toEqual({
      following: true,
      requested: false,
    });
    expect(prisma.follow.createMany).not.toHaveBeenCalled();
    expect(prisma.followRequest.createMany).not.toHaveBeenCalled();
  });

  it('unfollowing takes a waiting request back, and tells of what was there', async () => {
    prisma.follow.deleteMany.mockResolvedValue({ count: 0 });
    prisma.followRequest.deleteMany.mockResolvedValue({ count: 1 });

    await service.unfollow('me', 'them');

    expect(prisma.followRequest.deleteMany).toHaveBeenCalledWith({
      where: { requesterId: 'me', targetId: 'them' },
    });
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      FollowRequestEndedEvent.EVENT,
      new FollowRequestEndedEvent('me', 'them'),
    );

    // Removing a follower says no to their request the same way, from the other side.
    events.emitAsync.mockClear();
    prisma.follow.deleteMany.mockResolvedValue({ count: 1 });
    prisma.followRequest.deleteMany.mockResolvedValue({ count: 0 });
    await service.removeFollower('me', 'them');
    expect(events.emitAsync).toHaveBeenCalledWith(
      UserUnfollowedEvent.EVENT,
      new UserUnfollowedEvent('them', 'me'),
    );
  });
});
