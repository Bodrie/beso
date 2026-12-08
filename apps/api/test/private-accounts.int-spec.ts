import {
  type Notification,
  type Post,
  type UserPublic,
  accountExportSchema,
  activityListSchema,
  apiErrorSchema,
  conversationSchema,
  followStateSchema,
  meResponseSchema,
  notificationListSchema,
  postListSchema,
  postSchema,
  trendingTagListSchema,
  unreadCountSchema,
  userListSchema,
  userPublicSchema,
} from '@beso/shared';
import { achievementListSchema } from '@beso/shared/achievements';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import {
  type CreatedUser,
  type TestAgent,
  createUser,
  holdEveryBadge,
  login,
} from './setup/factories.js';

async function agentFor(t: TestApp, user: CreatedUser): Promise<TestAgent> {
  const agent = request.agent(t.server);
  await login(agent, user.email);
  return agent;
}

const createPost = async (agent: TestAgent, body: Record<string, unknown>): Promise<Post> =>
  postSchema.parse((await agent.post('/api/v1/posts').send(body).expect(201)).body);

const posts = async (agent: TestAgent, path: string): Promise<Post[]> =>
  postListSchema.parse((await agent.get(`/api/v1${path}`).expect(200)).body).items;

const people = async (agent: TestAgent, path: string): Promise<string[]> =>
  userListSchema
    .parse((await agent.get(`/api/v1${path}`).expect(200)).body)
    .items.map((user) => user.username);

const profile = async (agent: TestAgent, user: CreatedUser): Promise<UserPublic> =>
  userPublicSchema.parse((await agent.get(`/api/v1/users/${user.id}`).expect(200)).body);

const notifications = async (agent: TestAgent): Promise<Notification[]> =>
  notificationListSchema.parse((await agent.get('/api/v1/notifications').expect(200)).body).items;

/** `type:actor` of every notification, for comparing a member's list at a glance. */
const told = async (agent: TestAgent): Promise<string[]> =>
  (await notifications(agent)).map((item) => `${item.type}:${item.actor?.username ?? ''}`);

const follow = async (agent: TestAgent, user: CreatedUser) =>
  followStateSchema.parse((await agent.put(`/api/v1/users/${user.id}/follow`).expect(200)).body);

const waiting = async (agent: TestAgent): Promise<number> =>
  unreadCountSchema.parse(
    (await agent.get('/api/v1/users/me/follow-requests/count').expect(200)).body,
  ).count;

const message = (response: request.Response): string => apiErrorSchema.parse(response.body).message;

describe('private accounts and follow requests (ADR 0025)', () => {
  let t: TestApp;
  /** The one with the private account. */
  let alice: CreatedUser;
  /** Follows alice from before she went private. */
  let bob: CreatedUser;
  let carol: CreatedUser;
  let dave: CreatedUser;
  let aliceAgent: TestAgent;
  let bobAgent: TestAgent;
  let carolAgent: TestAgent;
  let daveAgent: TestAgent;

  beforeAll(async () => {
    t = await createTestApp();
    alice = await createUser(t.prisma, { username: 'alice' });
    bob = await createUser(t.prisma, { username: 'bob' });
    carol = await createUser(t.prisma, { username: 'carol' });
    dave = await createUser(t.prisma, { username: 'dave' });
    await holdEveryBadge(t.prisma, alice, bob, carol, dave);
    aliceAgent = await agentFor(t, alice);
    bobAgent = await agentFor(t, bob);
    carolAgent = await agentFor(t, carol);
    daveAgent = await agentFor(t, dave);
  });

  // Every test starts from the same four members: nobody private, bob following alice.
  beforeEach(async () => {
    await t.prisma.$transaction([
      t.prisma.notification.deleteMany(),
      t.prisma.activity.deleteMany(),
      t.prisma.message.deleteMany(),
      t.prisma.conversation.deleteMany(),
      t.prisma.block.deleteMany(),
      t.prisma.followRequest.deleteMany(),
      t.prisma.follow.deleteMany(),
      t.prisma.post.deleteMany(),
      t.prisma.user.updateMany({ data: { isPrivate: false } }),
    ]);
    await follow(bobAgent, alice);
    await t.prisma.notification.deleteMany();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const goPrivate = async () =>
    meResponseSchema.parse((await aliceAgent.put('/api/v1/users/me/private').expect(200)).body)
      .user;
  const goPublic = async () =>
    meResponseSchema.parse((await aliceAgent.delete('/api/v1/users/me/private').expect(200)).body)
      .user;

  it('switches the account, keeps the followers there are, and shows a stranger the header only', async () => {
    const pinned = await createPost(aliceAgent, { content: 'Pinned and mine' });
    await aliceAgent.put(`/api/v1/posts/${pinned.id}/pin`).expect(204);

    expect((await goPrivate()).isPrivate).toBe(true);
    // A second press changes nothing.
    expect((await goPrivate()).isPrivate).toBe(true);

    // bob followed before: he stays, and reads on.
    const asBob = await profile(bobAgent, alice);
    expect(asBob).toMatchObject({ isPrivate: true, followedByMe: true, pinnedPostId: pinned.id });
    expect(await people(bobAgent, `/users/${alice.id}/followers`)).toEqual(['bob']);

    // carol gets who it is and the numbers, and nothing that leads under the header.
    const asCarol = await profile(carolAgent, alice);
    expect(asCarol).toMatchObject({
      isPrivate: true,
      followedByMe: false,
      requestedByMe: false,
      pinnedPostId: null,
      counts: { posts: 1, followers: 1, following: 0 },
    });
    expect(await people(carolAgent, `/users/${alice.id}/followers`)).toEqual([]);
    expect(await people(carolAgent, `/users/${alice.id}/following`)).toEqual([]);
    expect(await posts(carolAgent, `/users/${alice.id}/posts`)).toEqual([]);
    const badges = await carolAgent.get(`/api/v1/users/${alice.id}/achievements`).expect(200);
    expect(achievementListSchema.parse(badges.body).items).toEqual([]);
    // She is still found, and may be asked.
    expect(await people(carolAgent, '/users?q=alice')).toEqual(['alice']);

    // Alice herself reads everything of hers.
    expect((await profile(aliceAgent, alice)).pinnedPostId).toBe(pinned.id);
    expect((await posts(aliceAgent, `/users/${alice.id}/posts`)).map((post) => post.id)).toEqual([
      pinned.id,
    ]);

    await request(t.server).put('/api/v1/users/me/private').expect(401);
    await request(t.server).get('/api/v1/users/me/follow-requests').expect(401);
  });

  it('asks instead of following, once, and tells the member', async () => {
    await goPrivate();

    expect(await follow(carolAgent, alice)).toEqual({ following: false, requested: true });
    expect(await follow(carolAgent, alice)).toEqual({ following: false, requested: true });

    expect(await profile(carolAgent, alice)).toMatchObject({
      followedByMe: false,
      requestedByMe: true,
      counts: { followers: 1 },
    });
    expect(await people(aliceAgent, '/users/me/follow-requests')).toEqual(['carol']);
    expect(await waiting(aliceAgent)).toBe(1);
    expect(await told(aliceAgent)).toEqual(['FOLLOW_REQUESTED:carol']);
    // Asking opens nothing.
    expect(await posts(carolAgent, `/users/${alice.id}/posts`)).toEqual([]);
    // Someone already asked is not suggested again.
    expect(await people(carolAgent, '/users/suggestions?limit=20')).not.toContain('alice');
    expect(await people(daveAgent, '/users/suggestions?limit=20')).toContain('alice');

    // A follower who presses again is neither asked about nor doubled.
    expect(await follow(bobAgent, alice)).toEqual({ following: true, requested: false });
    expect(await waiting(aliceAgent)).toBe(1);
  });

  it('accepting makes the request a follow and opens the account to that member', async () => {
    const post = await createPost(aliceAgent, { content: 'For my followers' });
    await goPrivate();
    await follow(carolAgent, alice);
    await carolAgent.get(`/api/v1/posts/${post.id}`).expect(404);

    await aliceAgent.put(`/api/v1/users/${carol.id}/follower`).expect(204);

    expect(await profile(carolAgent, alice)).toMatchObject({
      followedByMe: true,
      requestedByMe: false,
      counts: { followers: 2 },
    });
    expect(await people(aliceAgent, '/users/me/follow-requests')).toEqual([]);
    expect(await waiting(aliceAgent)).toBe(0);
    // Alice's "asked to follow you" reads on as the follow, already read; carol hears the yes.
    const [row] = await notifications(aliceAgent);
    expect(row).toMatchObject({ type: 'USER_FOLLOWED', actor: { username: 'carol' } });
    expect(row?.readAt).not.toBeNull();
    expect(await told(carolAgent)).toEqual(['FOLLOW_ACCEPTED:alice']);

    const read = postSchema.parse(
      (await carolAgent.get(`/api/v1/posts/${post.id}`).expect(200)).body,
    );
    expect(read.followersOnly).toBe(true);
    expect((await posts(carolAgent, '/posts')).map((item) => item.id)).toContain(post.id);

    // There is nothing left to accept.
    const again = await aliceAgent.put(`/api/v1/users/${carol.id}/follower`).expect(404);
    expect(message(again)).toBe('This member is not asking to follow you');

    // Unfollowing closes it again, and the "accepted" goes with the follow.
    await carolAgent.delete(`/api/v1/users/${alice.id}/follow`).expect(204);
    await carolAgent.get(`/api/v1/posts/${post.id}`).expect(404);
    expect(await told(carolAgent)).toEqual([]);
    expect(await told(aliceAgent)).toEqual([]);
  });

  it('a request ends without a word when it is declined or taken back', async () => {
    await goPrivate();

    await follow(carolAgent, alice);
    await aliceAgent.delete(`/api/v1/users/${carol.id}/follower`).expect(204);
    expect(await waiting(aliceAgent)).toBe(0);
    expect(await told(aliceAgent)).toEqual([]);
    expect(await told(carolAgent)).toEqual([]);
    expect(await profile(carolAgent, alice)).toMatchObject({
      followedByMe: false,
      requestedByMe: false,
    });

    // She may ask again, and take it back herself.
    await follow(carolAgent, alice);
    expect(await told(aliceAgent)).toEqual(['FOLLOW_REQUESTED:carol']);
    await carolAgent.delete(`/api/v1/users/${alice.id}/follow`).expect(204);
    expect(await waiting(aliceAgent)).toBe(0);
    expect(await told(aliceAgent)).toEqual([]);
    // bob, who follows, is untouched by any of it.
    expect(await people(aliceAgent, `/users/${alice.id}/followers`)).toEqual(['bob']);
  });

  it('keeps a private account’s posts from everyone who does not follow it', async () => {
    const post = await createPost(aliceAgent, { content: 'Quiet words #hushhush' });
    const poll = await createPost(aliceAgent, {
      content: 'Tea or coffee?',
      poll: { options: ['Tea', 'Coffee'], duration: '1d' },
    });
    const comment = await bobAgent
      .post(`/api/v1/posts/${post.id}/comments`)
      .send({ content: 'Heard' })
      .expect(201);
    await aliceAgent
      .patch(`/api/v1/posts/${post.id}`)
      .send({ content: 'Quiet words, edited #hushhush' });
    await goPrivate();

    // Reading: the post, what is under it and who liked it are not there for carol.
    await carolAgent.get(`/api/v1/posts/${post.id}`).expect(404);
    await carolAgent.get(`/api/v1/posts/${post.id}/comments`).expect(404);
    await carolAgent.get(`/api/v1/posts/${post.id}/revisions`).expect(404);
    await carolAgent.get(`/api/v1/posts/${post.id}/likes`).expect(404);
    await carolAgent.get(`/api/v1/posts/${post.id}/reposts`).expect(404);
    await carolAgent.get(`/api/v1/posts/${post.id}/quotes`).expect(404);
    await carolAgent.get(`/api/v1/comments/${comment.body.id}`).expect(404);
    await carolAgent.get(`/api/v1/comments/${comment.body.id}/replies`).expect(404);
    await carolAgent.get(`/api/v1/comments/${comment.body.id}/revisions`).expect(404);

    // Doing: nothing can be done to what cannot be seen.
    await carolAgent.put(`/api/v1/posts/${post.id}/like`).expect(404);
    await carolAgent.put(`/api/v1/posts/${post.id}/bookmark`).expect(404);
    await carolAgent.put(`/api/v1/posts/${post.id}/repost`).expect(404);
    await carolAgent.post(`/api/v1/posts/${post.id}/comments`).send({ content: 'Hi' }).expect(404);
    await carolAgent
      .put(`/api/v1/comments/${comment.body.id}/reaction`)
      .send({ type: 'LIKE' })
      .expect(404);
    const option = poll.poll?.options[0]?.id;
    await carolAgent
      .put(`/api/v1/posts/${poll.id}/poll/vote`)
      .send({ optionId: option })
      .expect(404);
    const quote = await carolAgent
      .post('/api/v1/posts')
      .send({ content: 'Look at this', quotedPostId: post.id })
      .expect(400);
    expect(apiErrorSchema.parse(quote.body).fields).toEqual({ quotedPostId: 'Unknown post' });
    const chat = conversationSchema.parse(
      (await carolAgent.put(`/api/v1/conversations/direct/${dave.id}`).expect(200)).body,
    );
    const shared = await carolAgent
      .post(`/api/v1/conversations/${chat.id}/messages`)
      .send({ content: 'Seen this?', postId: post.id })
      .expect(400);
    expect(apiErrorSchema.parse(shared.body).fields).toEqual({ postId: 'Unknown post' });

    // Lists: not in search, on the tag's page, in Explore, or among the trending tags.
    expect(await posts(carolAgent, '/search/posts?q=quiet')).toEqual([]);
    expect(await posts(carolAgent, '/tags/hushhush/posts')).toEqual([]);
    expect(await posts(carolAgent, '/explore/posts')).toEqual([]);
    expect(await posts(carolAgent, '/explore/posts?sort=popular')).toEqual([]);
    const trending = await carolAgent.get('/api/v1/tags/trending').expect(200);
    expect(trending.body).toEqual(trendingTagListSchema.parse({ items: [], nextCursor: null }));
    const suggested = await bobAgent.get('/api/v1/tags/suggest?q=hush').expect(200);
    expect(trendingTagListSchema.parse(suggested.body).items).toEqual([]);

    // bob follows: everything is where it was, marked as for followers.
    const asBob = postSchema.parse(
      (await bobAgent.get(`/api/v1/posts/${post.id}`).expect(200)).body,
    );
    expect(asBob).toMatchObject({ followersOnly: true, commentCount: 1 });
    expect((await posts(bobAgent, '/search/posts?q=quiet')).map((item) => item.id)).toEqual([
      post.id,
    ]);
    expect((await posts(bobAgent, '/tags/hushhush/posts')).map((item) => item.id)).toEqual([
      post.id,
    ]);
    expect((await posts(bobAgent, '/explore/posts')).map((item) => item.id)).toEqual([
      poll.id,
      post.id,
    ]);
    await bobAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    await bobAgent.put(`/api/v1/posts/${post.id}/bookmark`).expect(204);
    await bobAgent.put(`/api/v1/posts/${poll.id}/poll/vote`).send({ optionId: option }).expect(200);
    await bobAgent.get(`/api/v1/posts/${post.id}/revisions`).expect(200);

    // But nobody carries it further, a follower neither.
    const repost = await bobAgent.put(`/api/v1/posts/${post.id}/repost`).expect(403);
    expect(message(repost)).toBe('Posts of a private account cannot be reposted');
    const bobQuote = await bobAgent
      .post('/api/v1/posts')
      .send({ content: 'So true', quotedPostId: post.id })
      .expect(403);
    expect(message(bobQuote)).toBe('Posts of a private account cannot be quoted');
    // Her own quote of her own post stays inside the same circle.
    await createPost(aliceAgent, { content: 'As I said', quotedPostId: post.id });
  });

  it('closes what others made of the posts while the account was open', async () => {
    const post = await createPost(aliceAgent, { content: 'Said in the open' });
    const quote = await createPost(daveAgent, { content: 'Worth reading', quotedPostId: post.id });
    await daveAgent.put(`/api/v1/posts/${post.id}/repost`).expect(204);
    await carolAgent.put(`/api/v1/posts/${post.id}/bookmark`).expect(204);
    await follow(carolAgent, dave);
    await follow(bobAgent, dave);
    await goPrivate();

    // carol follows dave, not alice: the repost is gone from her feed and from dave's page,
    // the quote shows its empty frame, her bookmark is out of her list.
    const feed = await posts(carolAgent, '/posts');
    expect(feed.map((item) => item.id)).toEqual([quote.id]);
    expect(feed[0]?.quotedPost).toEqual({ unavailable: true });
    expect((await posts(carolAgent, `/users/${dave.id}/posts`)).map((item) => item.id)).toEqual([
      quote.id,
    ]);
    expect(await posts(carolAgent, '/users/me/bookmarks')).toEqual([]);
    const activities = activityListSchema.parse(
      (await carolAgent.get('/api/v1/activities').expect(200)).body,
    );
    // "dave quoted alice's post" shows dave's own words; "dave reposted alice's post" is hers.
    expect(activities.items.map((item) => item.type).toSorted()).toEqual(['POST_QUOTED']);

    // bob follows both: the repost and the embed are there.
    const bobFeed = await posts(bobAgent, '/posts');
    expect(bobFeed.map((item) => item.id)).toEqual([post.id, quote.id]);
    expect(bobFeed[0]?.repost?.by.username).toBe('dave');
    expect(bobFeed[1]?.quotedPost).toMatchObject({ id: post.id });
    const bobActivities = activityListSchema.parse(
      (await bobAgent.get('/api/v1/activities').expect(200)).body,
    );
    expect(bobActivities.items.map((item) => item.type)).toContain('POST_REPOSTED');

    // dave himself reposted it and no longer reads it; he can still take the repost back.
    await daveAgent.get(`/api/v1/posts/${post.id}`).expect(404);
    await daveAgent.delete(`/api/v1/posts/${post.id}/repost`).expect(204);
  });

  it('tells nobody about a post they cannot open', async () => {
    await goPrivate();
    await createPost(aliceAgent, { content: 'Thinking of @bob and @carol' });

    expect(await told(bobAgent)).toEqual(['MENTIONED_IN_POST:alice']);
    expect(await told(carolAgent)).toEqual([]);
  });

  it('opening the account again lets in everyone who was waiting', async () => {
    const post = await createPost(aliceAgent, { content: 'Open house' });
    await goPrivate();
    await follow(carolAgent, alice);
    await follow(daveAgent, alice);
    expect(await waiting(aliceAgent)).toBe(2);

    const me = await goPublic();

    expect(me).toMatchObject({ isPrivate: false, counts: { followers: 3 } });
    expect(await waiting(aliceAgent)).toBe(0);
    expect((await people(aliceAgent, `/users/${alice.id}/followers`)).toSorted()).toEqual([
      'bob',
      'carol',
      'dave',
    ]);
    expect(await told(carolAgent)).toEqual(['FOLLOW_ACCEPTED:alice']);
    expect(await told(daveAgent)).toEqual(['FOLLOW_ACCEPTED:alice']);
    // Her two "asked to follow you" read on as one day's new followers (R25 folds them).
    const [followed, ...rest] = await notifications(aliceAgent);
    expect(followed).toMatchObject({ type: 'USER_FOLLOWED', others: 1 });
    expect(rest).toEqual([]);
    const read = postSchema.parse(
      (await carolAgent.get(`/api/v1/posts/${post.id}`).expect(200)).body,
    );
    expect(read.followersOnly).toBe(false);
    // And a new follower is not asked about any more.
    await carolAgent.delete(`/api/v1/users/${alice.id}/follow`).expect(204);
    expect(await follow(carolAgent, alice)).toEqual({ following: true, requested: false });
  });

  it('a block takes a waiting request with it, in either direction', async () => {
    await goPrivate();
    await follow(carolAgent, alice);
    await follow(daveAgent, alice);

    await aliceAgent.put(`/api/v1/users/${carol.id}/block`).expect(204);
    await daveAgent.put(`/api/v1/users/${alice.id}/block`).expect(204);

    expect(await t.prisma.followRequest.count()).toBe(0);
    expect(await told(aliceAgent)).toEqual([]);
    // Lifting the block brings nothing back.
    await aliceAgent.delete(`/api/v1/users/${carol.id}/block`).expect(204);
    expect(await waiting(aliceAgent)).toBe(0);
    expect((await profile(carolAgent, alice)).requestedByMe).toBe(false);
  });

  it('puts the waiting requests of both directions into the export', async () => {
    await goPrivate();
    await follow(carolAgent, alice);

    const mine = accountExportSchema.parse(
      (await aliceAgent.get('/api/v1/users/me/export').expect(200)).body,
    );
    expect(mine.user.isPrivate).toBe(true);
    expect(mine.followRequests.sent).toEqual([]);
    expect(mine.followRequests.received.map((entry) => entry.username)).toEqual(['carol']);

    const hers = accountExportSchema.parse(
      (await carolAgent.get('/api/v1/users/me/export').expect(200)).body,
    );
    expect(hers.followRequests.sent.map((entry) => entry.username)).toEqual(['alice']);
    expect(hers.followRequests.received).toEqual([]);
  });
});
