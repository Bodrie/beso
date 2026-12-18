import {
  type Notification,
  commentSchema,
  notificationListSchema,
  postSchema,
  unreadCountSchema,
} from '@beso/shared';
import { type Socket, io } from 'socket.io-client';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import {
  TEST_PASSWORD,
  type CreatedUser,
  type TestAgent,
  cookiesFrom,
  createUser,
  holdEveryBadge,
} from './setup/factories.js';

/** Logs in and keeps the access token, which the socket handshake needs as a cookie header. */
async function sessionFor(
  t: TestApp,
  user: CreatedUser,
): Promise<{ agent: TestAgent; token: string }> {
  const agent = request.agent(t.server);
  const response = await agent
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: TEST_PASSWORD })
    .expect(200);
  return { agent, token: cookiesFrom(response.headers['set-cookie']).access_token ?? '' };
}

function connectAs(t: TestApp, token: string): Promise<Socket> {
  const socket = io(t.baseUrl, {
    transports: ['websocket'],
    autoConnect: false,
    reconnection: false,
    extraHeaders: { cookie: `access_token=${token}` },
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
    socket.connect();
  });
}

const list = async (agent: TestAgent, query = ''): Promise<Notification[]> =>
  notificationListSchema.parse((await agent.get(`/api/v1/notifications${query}`).expect(200)).body)
    .items;
const unread = async (agent: TestAgent): Promise<number> =>
  unreadCountSchema.parse((await agent.get('/api/v1/notifications/unread-count').expect(200)).body)
    .count;
const createPost = async (agent: TestAgent, content: string) =>
  postSchema.parse((await agent.post('/api/v1/posts').send({ content }).expect(201)).body);
const comment = async (agent: TestAgent, postId: string, content: string) =>
  commentSchema.parse(
    (await agent.post(`/api/v1/posts/${postId}/comments`).send({ content }).expect(201)).body,
  );

describe('notifications', () => {
  let t: TestApp;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let carol: CreatedUser;
  let aliceToken: string;
  let carolToken: string;
  let aliceAgent: TestAgent;
  let bobAgent: TestAgent;
  let carolAgent: TestAgent;

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
    alice = await createUser(t.prisma, { username: 'alice' });
    bob = await createUser(t.prisma, { username: 'bob' });
    carol = await createUser(t.prisma, { username: 'carol' });
    // Badges have their own tests (achievements.int-spec.ts).
    await holdEveryBadge(t.prisma, alice, bob, carol);
    ({ agent: aliceAgent, token: aliceToken } = await sessionFor(t, alice));
    ({ agent: bobAgent } = await sessionFor(t, bob));
    ({ agent: carolAgent, token: carolToken } = await sessionFor(t, carol));
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('tells a member what others did to their things, never about their own doing', async () => {
    const post = await createPost(aliceAgent, 'A post by alice');
    await aliceAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    await bobAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    const bobsComment = await comment(bobAgent, post.id, 'Bob comments');
    await aliceAgent.put(`/api/v1/comments/${bobsComment.id}/reaction`).send({ type: 'LOVE' });
    await bobAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
    await createPost(bobAgent, 'Hey @alice look');
    await comment(aliceAgent, post.id, 'Thanks @bob');

    const mine = await list(aliceAgent);
    expect(mine.map((n) => [n.type, n.actor?.username])).toEqual([
      ['MENTIONED_IN_POST', 'bob'],
      ['USER_FOLLOWED', 'bob'],
      ['POST_COMMENTED', 'bob'],
      ['POST_LIKED', 'bob'],
    ]);
    expect(mine[3]).toMatchObject({
      post: { id: post.id, excerpt: 'A post by alice' },
      comment: null,
      readAt: null,
    });
    expect(mine[2]).toMatchObject({
      post: { id: post.id },
      comment: { id: bobsComment.id, excerpt: 'Bob comments' },
    });
    expect(await unread(aliceAgent)).toBe(4);

    const bobs = await list(bobAgent);
    expect(bobs.map((n) => [n.type, n.actor?.username])).toEqual([
      ['MENTIONED_IN_COMMENT', 'alice'],
      ['COMMENT_REACTED', 'alice'],
    ]);
    expect(bobs[1]).toMatchObject({ post: { id: post.id }, comment: { id: bobsComment.id } });
    expect(await list(carolAgent)).toEqual([]);
  });

  it('keeps one row per event: a repeat refreshes it, an undo removes it', async () => {
    const post = await createPost(aliceAgent, 'Counting rows');
    const bobsComment = await comment(bobAgent, post.id, 'One comment');
    await aliceAgent.put(`/api/v1/comments/${bobsComment.id}/reaction`).send({ type: 'LIKE' });
    await bobAgent.post('/api/v1/notifications/read').expect(204);
    // Switching the emoji is not a new reaction; removing and putting it back is.
    await aliceAgent.put(`/api/v1/comments/${bobsComment.id}/reaction`).send({ type: 'WOW' });
    expect(await unread(bobAgent)).toBe(0);
    await aliceAgent.delete(`/api/v1/comments/${bobsComment.id}/reaction`).expect(200);
    await aliceAgent.put(`/api/v1/comments/${bobsComment.id}/reaction`).send({ type: 'LOVE' });
    const reacted = (await list(bobAgent)).filter(
      (n) => n.type === 'COMMENT_REACTED' && n.comment?.id === bobsComment.id,
    );
    expect(reacted).toHaveLength(1);
    expect(reacted[0]?.readAt).toBeNull();

    await carolAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    await carolAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
    const before = await list(aliceAgent);
    expect(before.filter((n) => n.actor?.username === 'carol').map((n) => n.type)).toEqual([
      'USER_FOLLOWED',
      'POST_LIKED',
    ]);
    await carolAgent.delete(`/api/v1/posts/${post.id}/like`).expect(204);
    await carolAgent.delete(`/api/v1/users/${alice.id}/follow`).expect(204);
    const after = await list(aliceAgent);
    expect(after.filter((n) => n.actor?.username === 'carol')).toEqual([]);
  });

  it('marks one or every notification read; somebody else’s is not found', async () => {
    // Two posts, so two items: likes of one post would read as one (see the grouping below).
    const first = await createPost(carolAgent, 'Carol here');
    const second = await createPost(carolAgent, 'Carol again');
    await aliceAgent.put(`/api/v1/posts/${first.id}/like`).expect(204);
    await bobAgent.put(`/api/v1/posts/${second.id}/like`).expect(204);
    const [newest, older] = await list(carolAgent);
    expect(await unread(carolAgent)).toBe(2);

    await carolAgent.post(`/api/v1/notifications/${newest?.id}/read`).expect(204);
    expect(await unread(carolAgent)).toBe(1);
    const marked = (await list(carolAgent)).find((n) => n.id === newest?.id);
    expect(marked?.readAt).toEqual(expect.any(String));
    await carolAgent.post(`/api/v1/notifications/${newest?.id}/read`).expect(204);
    expect((await list(carolAgent)).find((n) => n.id === newest?.id)?.readAt).toBe(marked?.readAt);

    await aliceAgent.post(`/api/v1/notifications/${older?.id}/read`).expect(404);
    await carolAgent.post('/api/v1/notifications/read').expect(204);
    expect(await unread(carolAgent)).toBe(0);
    expect((await list(carolAgent)).every((n) => n.readAt !== null)).toBe(true);
  });

  it('reads several people doing the same thing to the same thing as one item (R25)', async () => {
    const owner = await createUser(t.prisma, { name: 'Olive Owner' });
    const fans = await Promise.all(
      [1, 2, 3, 4].map((n) => createUser(t.prisma, { name: `Fan ${n}` })),
    );
    await holdEveryBadge(t.prisma, owner, ...fans);
    const { agent: ownerAgent } = await sessionFor(t, owner);
    const fanAgents = await Promise.all(fans.map(async (fan) => (await sessionFor(t, fan)).agent));
    const [one, two, three, four] = fanAgents;
    if (!one || !two || !three || !four) throw new Error('four fans');
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute));
    /** Puts a fan's notification of a type at a set time, so the order never hangs on timing. */
    const dated = (type: Notification['type'], fan: number, minute: number, postId?: string) =>
      t.prisma.notification.updateMany({
        where: {
          userId: owner.id,
          type,
          actorId: fans[fan - 1]?.id,
          ...(postId ? { postId } : {}),
        },
        data: { createdAt: at(minute) },
      });
    const shape = (item: Notification | undefined) =>
      item && {
        type: item.type,
        by: item.actor?.name,
        others: item.others,
        named: item.otherActors.map((actor) => actor.name),
      };

    const post = await createPost(ownerAgent, 'Everybody likes this');
    const other = await createPost(ownerAgent, 'Only one does');
    for (const agent of fanAgents) {
      // oxlint-disable-next-line no-await-in-loop -- one like after the other
      await agent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    }
    await one.put(`/api/v1/posts/${other.id}/like`).expect(204);
    await Promise.all([1, 2, 3, 4].map((fan) => dated('POST_LIKED', fan, fan, post.id)));
    await dated('POST_LIKED', 1, 0, other.id);

    // Four likes of one post are one item, the last to like first; the other post stands alone.
    let items = await list(ownerAgent);
    expect(items.map(shape)).toEqual([
      { type: 'POST_LIKED', by: 'Fan 4', others: 3, named: ['Fan 3', 'Fan 2'] },
      { type: 'POST_LIKED', by: 'Fan 1', others: 0, named: [] },
    ]);
    expect(items[0]?.post?.id).toBe(post.id);
    // The bell counts items, not rows.
    expect(await unread(ownerAgent)).toBe(2);

    // Rows of one moment (a seed, two requests in one millisecond) never name the person in
    // front a second time among the others.
    await Promise.all([1, 2, 3, 4].map((fan) => dated('POST_LIKED', fan, 4, post.id)));
    const tied = (await list(ownerAgent))[0];
    expect(tied?.others).toBe(3);
    expect(tied?.otherActors).toHaveLength(2);
    expect(tied?.otherActors.map((actor) => actor.id)).not.toContain(tied?.actor?.id);
    await Promise.all([1, 2, 3, 4].map((fan) => dated('POST_LIKED', fan, fan, post.id)));

    // A like taken back leaves the item, with the next person in front.
    await four.delete(`/api/v1/posts/${post.id}/like`).expect(204);
    items = await list(ownerAgent);
    expect(shape(items[0])).toEqual({
      type: 'POST_LIKED',
      by: 'Fan 3',
      others: 2,
      named: ['Fan 2', 'Fan 1'],
    });

    // Reading the item reads every row in it, and only those.
    await ownerAgent.post(`/api/v1/notifications/${items[0]?.id}/read`).expect(204);
    expect(await unread(ownerAgent)).toBe(1);
    expect(
      await t.prisma.notification.count({
        where: { userId: owner.id, postId: post.id, readAt: null },
      }),
    ).toBe(0);
    // A new like of the read item makes it unread again, on top, with everyone still in it.
    await four.put(`/api/v1/posts/${post.id}/like`).expect(204);
    items = await list(ownerAgent);
    expect(items[0]).toMatchObject({ readAt: null, others: 3, actor: { name: 'Fan 4' } });
    expect(await unread(ownerAgent)).toBe(2);
    await ownerAgent.post('/api/v1/notifications/read').expect(204);

    // Comments fold by the post and count people, not comments; reposts fold by the post too.
    await comment(one, post.id, 'First!');
    await comment(one, post.id, 'And again');
    const newest = await comment(two, post.id, 'Me too');
    await one.put(`/api/v1/posts/${post.id}/repost`).expect(204);
    await two.put(`/api/v1/posts/${post.id}/repost`).expect(204);
    await dated('POST_REPOSTED', 1, 20, post.id);
    await dated('POST_REPOSTED', 2, 21, post.id);
    await t.prisma.notification.updateMany({
      where: { userId: owner.id, type: 'POST_COMMENTED', commentId: newest.id },
      data: { createdAt: at(30) },
    });
    await t.prisma.notification.updateMany({
      where: { userId: owner.id, type: 'POST_COMMENTED', commentId: { not: newest.id } },
      data: { createdAt: at(25) },
    });
    const fresh = (await list(ownerAgent)).filter((item) => item.readAt === null);
    expect(fresh.map(shape)).toEqual([
      { type: 'POST_COMMENTED', by: 'Fan 2', others: 1, named: ['Fan 1'] },
      { type: 'POST_REPOSTED', by: 'Fan 2', others: 1, named: ['Fan 1'] },
    ]);
    expect(fresh[0]?.comment?.id).toBe(newest.id);

    // New followers fold by the day; a mention is always its own item.
    await one.put(`/api/v1/users/${owner.id}/follow`).expect(200);
    await two.put(`/api/v1/users/${owner.id}/follow`).expect(200);
    await three.put(`/api/v1/users/${owner.id}/follow`).expect(200);
    await dated('USER_FOLLOWED', 1, 40);
    await dated('USER_FOLLOWED', 2, 41);
    await t.prisma.notification.updateMany({
      where: { userId: owner.id, type: 'USER_FOLLOWED', actorId: fans[2]?.id },
      data: { createdAt: new Date(Date.UTC(2026, 9, 31, 23, 0)) },
    });
    await createPost(one, `Hello @${owner.username}`);
    await createPost(two, `And hello @${owner.username}`);
    const follows = (await list(ownerAgent)).filter((item) => item.type === 'USER_FOLLOWED');
    expect(follows.map(shape)).toEqual([
      { type: 'USER_FOLLOWED', by: 'Fan 2', others: 1, named: ['Fan 1'] },
      { type: 'USER_FOLLOWED', by: 'Fan 3', others: 0, named: [] },
    ]);
    const mentions = (await list(ownerAgent)).filter((item) => item.type === 'MENTIONED_IN_POST');
    expect(mentions.map((item) => item.others)).toEqual([0, 0]);

    // Paging walks the items one by one without showing any twice.
    const whole = (await list(ownerAgent)).map((item) => item.id);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const from: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      // oxlint-disable-next-line no-await-in-loop -- a page needs the cursor of the one before
      const answer = await ownerAgent.get(`/api/v1/notifications?limit=2${from}`).expect(200);
      const page = notificationListSchema.parse(answer.body);
      paged.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(paged).toEqual(whole);
  });

  it('writes nothing of a kind the member switched off (R25)', async () => {
    const quiet = await createUser(t.prisma);
    await holdEveryBadge(t.prisma, quiet);
    const { agent } = await sessionFor(t, quiet);
    const post = await createPost(agent, 'Do not tell me about likes');
    const setting = (notificationsOff: string[]) =>
      agent.patch('/api/v1/users/me/settings').send({ notificationsOff });

    await setting(['likes']).expect(200);
    await bobAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    const said = await comment(bobAgent, post.id, 'But comments, yes');
    await bobAgent.put(`/api/v1/comments/${said.id}/reaction`).send({ type: 'LIKE' });
    expect((await list(agent)).map((item) => item.type)).toEqual(['POST_COMMENTED']);
    expect(await unread(agent)).toBe(1);

    // Back on: what happens from now on is told again; what was not written stays unwritten.
    await setting([]).expect(200);
    await aliceAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    expect((await list(agent)).map((item) => item.type)).toEqual(['POST_LIKED', 'POST_COMMENTED']);
    expect((await list(agent))[0]).toMatchObject({ actor: { username: 'alice' }, others: 0 });

    const refused = await setting(['everything']).expect(400);
    expect((refused.body as { fields?: Record<string, string> }).fields).toHaveProperty(
      'notificationsOff.0',
    );
  });

  it('says nothing about a post the member cannot open: its author blocked, blocking or suspended', async () => {
    // Audit 2026-12-18: a reply to a member's comment carries the words of the post it is
    // under, which is someone else's; only a private author used to be asked about.
    const pia = await createUser(t.prisma);
    const quinn = await createUser(t.prisma);
    const rex = await createUser(t.prisma);
    await holdEveryBadge(t.prisma, pia, quinn, rex);
    const { agent: piaAgent } = await sessionFor(t, pia);
    const { agent: quinnAgent } = await sessionFor(t, quinn);
    const { agent: rexAgent } = await sessionFor(t, rex);
    const reply = (agent: TestAgent, postId: string, parentId: string) =>
      agent
        .post(`/api/v1/posts/${postId}/comments`)
        .send({ content: 'A reply', parentId })
        .expect(201);
    const quinnsRows = () => t.prisma.notification.count({ where: { userId: quinn.id } });

    // Quinn answers Pia's post and Bob replies to Quinn: Quinn hears of it, with Pia's words.
    const piasPost = await createPost(piaAgent, 'Pia writes this');
    const underPia = await comment(quinnAgent, piasPost.id, 'Quinn answers');
    await reply(bobAgent, piasPost.id, underPia.id);
    expect((await list(quinnAgent)).map((n) => [n.type, n.post?.excerpt])).toEqual([
      ['COMMENT_REPLIED', 'Pia writes this'],
    ]);
    expect(await unread(quinnAgent)).toBe(1);

    // Pia blocks Quinn: the row written before leaves the list and the count, and another
    // reply under her post writes nothing.
    await piaAgent.put(`/api/v1/users/${quinn.id}/block`).expect(204);
    expect(await list(quinnAgent)).toEqual([]);
    expect(await unread(quinnAgent)).toBe(0);
    await reply(carolAgent, piasPost.id, underPia.id);
    expect(await quinnsRows()).toBe(1);

    // The same for an author who is suspended.
    const rexsPost = await createPost(rexAgent, 'Rex writes this');
    const underRex = await comment(quinnAgent, rexsPost.id, 'Quinn answers Rex');
    await reply(bobAgent, rexsPost.id, underRex.id);
    expect((await list(quinnAgent)).map((n) => n.post?.excerpt)).toEqual(['Rex writes this']);
    await t.prisma.user.update({ where: { id: rex.id }, data: { suspendedAt: new Date() } });
    expect(await list(quinnAgent)).toEqual([]);
    // Nobody replies under a suspended member's post any more (ADR 0033 §9), so nothing is written.
    await carolAgent
      .post(`/api/v1/posts/${rexsPost.id}/comments`)
      .send({ content: 'A reply', parentId: underRex.id })
      .expect(404);
    expect(await quinnsRows()).toBe(2);
  });

  it('pages with the cursor, newest first', async () => {
    const reader = await createUser(t.prisma);
    const { agent } = await sessionFor(t, reader);
    const posts = await t.prisma.post.createManyAndReturn({
      data: Array.from({ length: 25 }, (_, i) => ({
        authorId: reader.id,
        content: `post ${i}`,
      })),
      select: { id: true },
    });
    await t.prisma.notification.createMany({
      data: posts.map((post, i) => ({
        userId: reader.id,
        type: 'POST_LIKED' as const,
        actorId: bob.id,
        postId: post.id,
        createdAt: new Date(Date.UTC(2026, 9, 1, 0, i)),
      })),
    });

    const first = notificationListSchema.parse(
      (await agent.get('/api/v1/notifications?limit=20').expect(200)).body,
    );
    expect(first.items).toHaveLength(20);
    expect(first.items[0]?.post?.excerpt).toBe('post 24');
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = notificationListSchema.parse(
      (
        await agent
          .get(
            `/api/v1/notifications?limit=20&cursor=${encodeURIComponent(first.nextCursor ?? '')}`,
          )
          .expect(200)
      ).body,
    );
    expect(second.items.map((n) => n.post?.excerpt)).toEqual([
      'post 4',
      'post 3',
      'post 2',
      'post 1',
      'post 0',
    ]);
    expect(second.nextCursor).toBeNull();
    expect(await unread(agent)).toBe(25);
  });

  it('pushes the notification to the recipient’s sockets only', async () => {
    const aliceSocket = await connectAs(t, aliceToken);
    const carolSocket = await connectAs(t, carolToken);
    const toAlice = new Promise<unknown>((resolve) =>
      aliceSocket.once('notification:new', resolve),
    );
    const toCarol = vi.fn();
    carolSocket.on('notification:new', toCarol);
    try {
      const post = await createPost(aliceAgent, 'Push me');
      await bobAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);

      expect(await toAlice).toMatchObject({
        type: 'POST_LIKED',
        actor: { username: 'bob' },
        post: { id: post.id, excerpt: 'Push me' },
        readAt: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(toCarol).not.toHaveBeenCalled();
    } finally {
      aliceSocket.disconnect();
      carolSocket.disconnect();
    }
  });
});
