import {
  apiErrorSchema,
  knownFollowersSchema,
  notificationListSchema,
  userListSchema,
  userPublicSchema,
} from '@beso/shared';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import { type CreatedUser, type TestAgent, createUser, login } from './setup/factories.js';

async function agentFor(t: TestApp, user: CreatedUser): Promise<TestAgent> {
  const agent = request.agent(t.server);
  await login(agent, user.email);
  return agent;
}

const MISSING = '00000000-0000-7000-8000-000000000000';

describe('follows', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('follows and unfollows idempotently, updating counts and flags on both sides', async () => {
    const me = await createUser(t.prisma);
    const them = await createUser(t.prisma);
    const myAgent = await agentFor(t, me);
    const theirAgent = await agentFor(t, them);

    await myAgent.put(`/api/v1/users/${them.id}/follow`).expect(200);
    await myAgent.put(`/api/v1/users/${them.id}/follow`).expect(200);

    const theirProfile = userPublicSchema.parse(
      (await myAgent.get(`/api/v1/users/${them.id}`).expect(200)).body,
    );
    expect(theirProfile).toMatchObject({
      followedByMe: true,
      followsMe: false,
      counts: { followers: 1, following: 0 },
    });
    const myProfileSeenByThem = userPublicSchema.parse(
      (await theirAgent.get(`/api/v1/users/${me.id}`).expect(200)).body,
    );
    expect(myProfileSeenByThem).toMatchObject({
      followedByMe: false,
      followsMe: true,
      counts: { followers: 0, following: 1 },
    });

    await myAgent.delete(`/api/v1/users/${them.id}/follow`).expect(204);
    await myAgent.delete(`/api/v1/users/${them.id}/follow`).expect(204);

    const after = userPublicSchema.parse(
      (await myAgent.get(`/api/v1/users/${them.id}`).expect(200)).body,
    );
    expect(after).toMatchObject({ followedByMe: false, counts: { followers: 0 } });
  });

  it('refuses self-follow and unknown users', async () => {
    const me = await createUser(t.prisma);
    const myAgent = await agentFor(t, me);

    const self = await myAgent.put(`/api/v1/users/${me.id}/follow`).expect(400);
    expect(apiErrorSchema.parse(self.body).message).toBe('You cannot follow yourself');
    await myAgent.put(`/api/v1/users/${MISSING}/follow`).expect(404);
    await myAgent.delete(`/api/v1/users/${MISSING}/follow`).expect(404);
    await myAgent.get(`/api/v1/users/${MISSING}/followers`).expect(404);
    await request(t.server).put(`/api/v1/users/${me.id}/follow`).expect(401);
  });

  it('lists followers and following, most recent first, with cursor paging', async () => {
    const star = await createUser(t.prisma);
    const fans = [
      await createUser(t.prisma),
      await createUser(t.prisma),
      await createUser(t.prisma),
    ];
    const starAgent = await agentFor(t, star);
    for (const fan of fans) {
      // oxlint-disable-next-line no-await-in-loop -- sequential so createdAt ordering is deterministic
      await (await agentFor(t, fan)).put(`/api/v1/users/${star.id}/follow`).expect(200);
    }

    const page1 = userListSchema.parse(
      (await starAgent.get(`/api/v1/users/${star.id}/followers?limit=2`).expect(200)).body,
    );
    expect(page1.items.map((u) => u.id)).toEqual([fans[2]!.id, fans[1]!.id]);
    expect(page1.items[0]).toMatchObject({ followsMe: true, followedByMe: false });
    expect(page1.nextCursor).not.toBeNull();

    const page2 = userListSchema.parse(
      (
        await starAgent
          .get(`/api/v1/users/${star.id}/followers?limit=2&cursor=${page1.nextCursor}`)
          .expect(200)
      ).body,
    );
    expect(page2.items.map((u) => u.id)).toEqual([fans[0]!.id]);
    expect(page2.nextCursor).toBeNull();

    const following = userListSchema.parse(
      (await starAgent.get(`/api/v1/users/${fans[0]!.id}/following`).expect(200)).body,
    );
    expect(following.items.map((u) => u.id)).toEqual([star.id]);
    expect(following.items[0]).toMatchObject({ followedByMe: false, followsMe: false });

    // The cursor still works after the row it points at disappears.
    await (await agentFor(t, fans[1]!)).delete(`/api/v1/users/${star.id}/follow`).expect(204);
    const afterUnfollow = userListSchema.parse(
      (
        await starAgent
          .get(`/api/v1/users/${star.id}/followers?limit=2&cursor=${page1.nextCursor}`)
          .expect(200)
      ).body,
    );
    expect(afterUnfollow.items.map((u) => u.id)).toEqual([fans[0]!.id]);
  });

  it('shows follow flags in search results and suggestions', async () => {
    const me = await createUser(t.prisma);
    const followed = await createUser(t.prisma, { username: 'flagged_user' });
    const myAgent = await agentFor(t, me);
    await myAgent.put(`/api/v1/users/${followed.id}/follow`).expect(200);

    const search = userListSchema.parse(
      (await myAgent.get('/api/v1/users?q=flagged_user').expect(200)).body,
    );
    expect(search.items[0]).toMatchObject({ id: followed.id, followedByMe: true });

    const suggestions = userListSchema.parse(
      (await myAgent.get('/api/v1/users/suggestions?limit=20').expect(200)).body,
    );
    expect(suggestions.items.map((u) => u.id)).not.toContain(followed.id);
  });

  it('removes a follower without a block: the follow and its notification go, and they may follow again', async () => {
    const me = await createUser(t.prisma);
    const them = await createUser(t.prisma);
    const myAgent = await agentFor(t, me);
    const theirAgent = await agentFor(t, them);
    const followNotices = async () =>
      notificationListSchema
        .parse((await myAgent.get('/api/v1/notifications').expect(200)).body)
        .items.filter((item) => item.type === 'USER_FOLLOWED' && item.actor?.id === them.id);
    const asISeeThem = async () =>
      userPublicSchema.parse((await myAgent.get(`/api/v1/users/${them.id}`).expect(200)).body);

    await theirAgent.put(`/api/v1/users/${me.id}/follow`).expect(200);
    await myAgent.put(`/api/v1/users/${them.id}/follow`).expect(200);
    expect(await followNotices()).toHaveLength(1);

    await myAgent.delete(`/api/v1/users/${them.id}/follower`).expect(204);
    await myAgent.delete(`/api/v1/users/${them.id}/follower`).expect(204);
    // Their follow is gone, mine stays; the counts on both sides follow.
    expect(await asISeeThem()).toMatchObject({
      followsMe: false,
      followedByMe: true,
      counts: { followers: 1, following: 0 },
    });
    const mine = userPublicSchema.parse(
      (await theirAgent.get(`/api/v1/users/${me.id}`).expect(200)).body,
    );
    expect(mine).toMatchObject({ followedByMe: false, counts: { followers: 0, following: 1 } });
    expect(await followNotices()).toHaveLength(0);

    // Nothing stops them from following again, and an unknown member is a 404.
    await theirAgent.put(`/api/v1/users/${me.id}/follow`).expect(200);
    expect(await asISeeThem()).toMatchObject({ followsMe: true });
    const missing = await myAgent.delete(`/api/v1/users/${MISSING}/follower`).expect(404);
    expect(apiErrorSchema.parse(missing.body).code).toBe('NOT_FOUND');
  });

  it('tells which of a member’s followers the viewer follows: a count and the newest three', async () => {
    const viewer = await createUser(t.prisma);
    const star = await createUser(t.prisma);
    const stranger = await createUser(t.prisma);
    const friends = await Promise.all(
      [1, 2, 3, 4].map((n) => createUser(t.prisma, { name: `Friend ${n}` })),
    );
    const viewerAgent = await agentFor(t, viewer);
    const known = async (agent: TestAgent, userId: string) =>
      knownFollowersSchema.parse(
        (await agent.get(`/api/v1/users/${userId}/followers/known`).expect(200)).body,
      );
    // The star is followed by the four friends (the first the longest ago), a stranger and the viewer.
    await t.prisma.follow.createMany({
      data: [
        ...friends.map((friend, index) => ({
          followerId: friend.id,
          followeeId: star.id,
          createdAt: new Date(Date.UTC(2026, 10, 1, 12, index)),
        })),
        { followerId: stranger.id, followeeId: star.id },
        { followerId: viewer.id, followeeId: star.id },
        // The viewer follows the four friends, not the stranger.
        ...friends.map((friend) => ({ followerId: viewer.id, followeeId: friend.id })),
      ],
    });

    const all = await known(viewerAgent, star.id);
    expect(all.total).toBe(4);
    expect(all.items.map((user) => user.name)).toEqual(['Friend 4', 'Friend 3', 'Friend 2']);

    // A suspended friend and one the viewer no longer follows are not counted.
    await t.prisma.user.update({
      where: { id: friends[3]!.id },
      data: { suspendedAt: new Date() },
    });
    await viewerAgent.delete(`/api/v1/users/${friends[2]!.id}/follow`).expect(204);
    const fewer = await known(viewerAgent, star.id);
    expect(fewer.total).toBe(2);
    expect(fewer.items.map((user) => user.name)).toEqual(['Friend 2', 'Friend 1']);

    // Nothing about oneself, nothing across a block, and nobody for a viewer who follows none of them.
    expect(await known(viewerAgent, viewer.id)).toEqual({ items: [], total: 0 });
    expect(await known(await agentFor(t, stranger), star.id)).toEqual({ items: [], total: 0 });
    await viewerAgent.put(`/api/v1/users/${star.id}/block`).expect(204);
    expect(await known(viewerAgent, star.id)).toEqual({ items: [], total: 0 });
    await viewerAgent.get(`/api/v1/users/${MISSING}/followers/known`).expect(404);
  });

  it('leaves blocked and suspended members out of both lists, and shows none of theirs', async () => {
    // Audit 2026-12-18: the lists asked only whether the account was private.
    const viewer = await createUser(t.prisma);
    const star = await createUser(t.prisma);
    const friend = await createUser(t.prisma);
    const blocker = await createUser(t.prisma);
    const blocked = await createUser(t.prisma);
    const suspended = await createUser(t.prisma);
    const others = [friend, blocker, blocked, suspended];
    // Each of them follows the star, and the star follows each of them back.
    await t.prisma.follow.createMany({
      data: others.flatMap((user) => [
        { followerId: user.id, followeeId: star.id },
        { followerId: star.id, followeeId: user.id },
      ]),
    });
    const viewerAgent = await agentFor(t, viewer);
    await (await agentFor(t, blocker)).put(`/api/v1/users/${viewer.id}/block`).expect(204);
    await viewerAgent.put(`/api/v1/users/${blocked.id}/block`).expect(204);
    await t.prisma.user.update({ where: { id: suspended.id }, data: { suspendedAt: new Date() } });
    const ids = async (agent: TestAgent, path: string) =>
      userListSchema
        .parse((await agent.get(`/api/v1/users/${path}`).expect(200)).body)
        .items.map((user) => user.id)
        .toSorted();

    expect(await ids(viewerAgent, `${star.id}/followers`)).toEqual([friend.id]);
    expect(await ids(viewerAgent, `${star.id}/following`)).toEqual([friend.id]);
    // Whoever is blocked either way, or suspended, has no lists for the viewer.
    for (const user of [blocker, blocked, suspended]) {
      // oxlint-disable-next-line no-await-in-loop -- three members, two requests each
      expect(await ids(viewerAgent, `${user.id}/followers`)).toEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- as above
      expect(await ids(viewerAgent, `${user.id}/following`)).toEqual([]);
    }
    // The star, blocked by nobody, still sees everyone but the suspended member.
    const starAgent = await agentFor(t, star);
    const shown = [friend, blocker, blocked].map((user) => user.id).toSorted();
    expect(await ids(starAgent, `${star.id}/followers`)).toEqual(shown);
    expect(await ids(starAgent, `${star.id}/following`)).toEqual(shown);
  });
});
