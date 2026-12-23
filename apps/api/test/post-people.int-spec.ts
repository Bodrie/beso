import { randomUUID } from 'node:crypto';
import {
  type Post,
  apiErrorSchema,
  postListSchema,
  postSchema,
  userListSchema,
} from '@beso/shared';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import { type CreatedUser, type TestAgent, createUser, login } from './setup/factories.js';

async function agentFor(t: TestApp, user: CreatedUser): Promise<TestAgent> {
  const agent = request.agent(t.server);
  await login(agent, user.email);
  return agent;
}

const createPost = async (
  agent: TestAgent,
  body: { content: string; quotedPostId?: string },
): Promise<Post> =>
  postSchema.parse((await agent.post('/api/v1/posts').send(body).expect(201)).body);

const people = async (agent: TestAgent, path: string) =>
  userListSchema.parse((await agent.get(`/api/v1${path}`).expect(200)).body);

const usernames = async (agent: TestAgent, path: string) =>
  (await people(agent, path)).items.map((user) => user.username);

/** Minutes after a fixed moment, so the order of a list never hangs on two calls' timing. */
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute));

describe('who liked, reposted and quoted a post', () => {
  let t: TestApp;
  let alice: CreatedUser;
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
    aliceAgent = await agentFor(t, alice);
    bobAgent = await agentFor(t, bob);
    carolAgent = await agentFor(t, carol);
    daveAgent = await agentFor(t, dave);
    // carol follows bob; dave follows alice.
    await carolAgent.put(`/api/v1/users/${bob.id}/follow`).expect(200);
    await daveAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('lists who liked a post, newest like first, in pages, with the reader’s own follow flags', async () => {
    const post = await createPost(aliceAgent, { content: 'Like me' });
    await t.prisma.postLike.createMany({
      data: [
        { postId: post.id, userId: bob.id, createdAt: at(1) },
        { postId: post.id, userId: carol.id, createdAt: at(2) },
        { postId: post.id, userId: dave.id, createdAt: at(3) },
      ],
    });

    const first = await people(aliceAgent, `/posts/${post.id}/likes?limit=2`);
    expect(first.items.map((user) => user.username)).toEqual(['dave', 'carol']);
    expect(first.items[0]).toMatchObject({ followsMe: true, followedByMe: false });
    expect(first.nextCursor).toEqual(expect.any(String));
    const rest = await people(
      aliceAgent,
      `/posts/${post.id}/likes?limit=2&cursor=${first.nextCursor}`,
    );
    expect(rest.items.map((user) => user.username)).toEqual(['bob']);
    expect(rest.nextCursor).toBeNull();

    // Anyone who can open the post reads the list, each with their own view of the people.
    const asCarol = await people(carolAgent, `/posts/${post.id}/likes`);
    expect(asCarol.items.map((user) => [user.username, user.followedByMe])).toEqual([
      ['dave', false],
      ['carol', false],
      ['bob', true],
    ]);

    // A like taken back leaves the list.
    await carolAgent.delete(`/api/v1/posts/${post.id}/like`).expect(204);
    expect(await usernames(aliceAgent, `/posts/${post.id}/likes`)).toEqual(['dave', 'bob']);
    // A post nobody liked has an empty list, not an error.
    const quiet = await createPost(aliceAgent, { content: 'Nobody yet' });
    expect(await people(aliceAgent, `/posts/${quiet.id}/likes`)).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('lists who reposted plainly, newest first; a quote is not in that list', async () => {
    const post = await createPost(aliceAgent, { content: 'Repost me' });
    await bobAgent.put(`/api/v1/posts/${post.id}/repost`).expect(204);
    await carolAgent.put(`/api/v1/posts/${post.id}/repost`).expect(204);
    await t.prisma.repost.updateMany({
      where: { postId: post.id, userId: bob.id },
      data: { createdAt: at(1) },
    });
    await t.prisma.repost.updateMany({
      where: { postId: post.id, userId: carol.id },
      data: { createdAt: at(2) },
    });
    await createPost(daveAgent, { content: 'My two cents', quotedPostId: post.id });

    expect(await usernames(aliceAgent, `/posts/${post.id}/reposts`)).toEqual(['carol', 'bob']);
    const page = await people(aliceAgent, `/posts/${post.id}/reposts?limit=1`);
    expect(page.items.map((user) => user.username)).toEqual(['carol']);
    expect(
      await usernames(aliceAgent, `/posts/${post.id}/reposts?limit=1&cursor=${page.nextCursor}`),
    ).toEqual(['bob']);

    await carolAgent.delete(`/api/v1/posts/${post.id}/repost`).expect(204);
    expect(await usernames(aliceAgent, `/posts/${post.id}/reposts`)).toEqual(['bob']);
  });

  it('lists the quotes of a post as posts, newest first, without those of muted authors', async () => {
    const post = await createPost(aliceAgent, { content: 'Quote me' });
    const older = await createPost(bobAgent, { content: 'First take', quotedPostId: post.id });
    const newer = await createPost(carolAgent, { content: 'Second take', quotedPostId: post.id });
    await t.prisma.post.update({ where: { id: older.id }, data: { createdAt: at(1) } });
    await t.prisma.post.update({ where: { id: newer.id }, data: { createdAt: at(2) } });
    await bobAgent.put(`/api/v1/posts/${post.id}/repost`).expect(204);

    const quotes = postListSchema.parse(
      (await aliceAgent.get(`/api/v1/posts/${post.id}/quotes`).expect(200)).body,
    );
    expect(quotes.items.map((item) => item.id)).toEqual([newer.id, older.id]);
    expect(quotes.items[0]?.quotedPost).toMatchObject({ id: post.id });
    expect(quotes.nextCursor).toBeNull();

    const page = postListSchema.parse(
      (await aliceAgent.get(`/api/v1/posts/${post.id}/quotes?limit=1`).expect(200)).body,
    );
    expect(page.items.map((item) => item.id)).toEqual([newer.id]);
    const rest = postListSchema.parse(
      (
        await aliceAgent
          .get(`/api/v1/posts/${post.id}/quotes?limit=1&cursor=${page.nextCursor}`)
          .expect(200)
      ).body,
    );
    expect(rest.items.map((item) => item.id)).toEqual([older.id]);

    // Dave muted carol: her quote is out of his list, as it is out of his feeds.
    await daveAgent.put(`/api/v1/users/${carol.id}/mute`).expect(204);
    const asDave = postListSchema.parse(
      (await daveAgent.get(`/api/v1/posts/${post.id}/quotes`).expect(200)).body,
    );
    expect(asDave.items.map((item) => item.id)).toEqual([older.id]);
    await daveAgent.delete(`/api/v1/users/${carol.id}/mute`).expect(204);
  });

  it('leaves out people across a block, and a post one cannot open has no lists', async () => {
    const erin = await createUser(t.prisma, { username: 'erin' });
    const frank = await createUser(t.prisma, { username: 'frank' });
    const erinAgent = await agentFor(t, erin);
    const frankAgent = await agentFor(t, frank);
    const post = await createPost(aliceAgent, { content: 'Seen from both sides' });
    await erinAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    await erinAgent.put(`/api/v1/posts/${post.id}/repost`).expect(204);
    await bobAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    await bobAgent.put(`/api/v1/posts/${post.id}/repost`).expect(204);
    const erins = await createPost(erinAgent, { content: 'Mine' });
    await frankAgent.put(`/api/v1/users/${erin.id}/block`).expect(204);

    // Neither side of the block reads the other in a list; everyone else still does.
    expect(await usernames(frankAgent, `/posts/${post.id}/likes`)).toEqual(['bob']);
    expect(await usernames(frankAgent, `/posts/${post.id}/reposts`)).toEqual(['bob']);
    await frankAgent.put(`/api/v1/posts/${post.id}/like`).expect(204);
    expect(await usernames(erinAgent, `/posts/${post.id}/likes`)).not.toContain('frank');
    expect(await usernames(aliceAgent, `/posts/${post.id}/likes`)).toEqual(
      expect.arrayContaining(['erin', 'frank', 'bob']),
    );

    // The blocked member's post does not exist for the blocker, and so neither do its lists.
    await Promise.all(
      ['likes', 'reposts', 'quotes'].map(async (list) => {
        const refused = await frankAgent.get(`/api/v1/posts/${erins.id}/${list}`).expect(404);
        expect(apiErrorSchema.parse(refused.body).code).toBe('NOT_FOUND');
        await aliceAgent.get(`/api/v1/posts/${randomUUID()}/${list}`).expect(404);
        const malformed = await aliceAgent.get(`/api/v1/posts/not-an-id/${list}`).expect(400);
        expect(apiErrorSchema.parse(malformed.body)).toMatchObject({
          code: 'VALIDATION_ERROR',
          fields: { id: expect.any(String) },
        });
      }),
    );
    // A suspended member leaves every list, as everywhere else.
    await t.prisma.user.update({ where: { id: bob.id }, data: { suspendedAt: new Date() } });
    expect(await usernames(aliceAgent, `/posts/${post.id}/likes`)).not.toContain('bob');
    expect(await usernames(aliceAgent, `/posts/${post.id}/reposts`)).toEqual(['erin']);
    await t.prisma.user.update({ where: { id: bob.id }, data: { suspendedAt: null } });

    await request(t.server).get(`/api/v1/posts/${post.id}/likes`).expect(401);
  });

  it('names two likers on every post for its "Liked by" line, people the reader follows first', async () => {
    const [gina, hank, ivan, jade, kim, leo] = await Promise.all(
      ['gina', 'hank', 'ivan', 'jade', 'kim', 'leo'].map((username) =>
        createUser(t.prisma, { username }),
      ),
    );
    if (!gina || !hank || !ivan || !jade || !kim || !leo) throw new Error('members missing');
    const ginaAgent = await agentFor(t, gina);
    const post = await createPost(aliceAgent, { content: 'Who likes this?' });
    const quiet = await createPost(aliceAgent, { content: 'Nobody yet' });
    await t.prisma.postLike.createMany({
      data: [hank, ivan, jade, gina, kim, leo].map((user, minute) => ({
        postId: post.id,
        userId: user.id,
        createdAt: at(minute),
      })),
    });
    // Gina follows hank (the oldest like), blocks kim and mutes leo (the two newest).
    await ginaAgent.put(`/api/v1/users/${hank.id}/follow`).expect(200);
    await ginaAgent.put(`/api/v1/users/${kim.id}/block`).expect(204);
    await ginaAgent.put(`/api/v1/users/${leo.id}/mute`).expect(204);

    const likersIn = (item: Post | undefined) => item?.likers.map((user) => user.username);
    const single = postSchema.parse(
      (await ginaAgent.get(`/api/v1/posts/${post.id}`).expect(200)).body,
    );
    // Followed first however old; then the latest, past herself and whom she silenced.
    expect(likersIn(single)).toEqual(['hank', 'jade']);
    expect(single).toMatchObject({ likeCount: 6, likedByMe: true });

    // Every list names the same people, in one go for the page.
    const profile = postListSchema.parse(
      (await ginaAgent.get(`/api/v1/users/${alice.id}/posts`).expect(200)).body,
    );
    expect(likersIn(profile.items.find((item) => item.id === post.id))).toEqual(['hank', 'jade']);
    expect(likersIn(profile.items.find((item) => item.id === quiet.id))).toEqual([]);

    // Someone who follows none of them and silenced nobody gets the latest two.
    const asAlice = postSchema.parse(
      (await aliceAgent.get(`/api/v1/posts/${post.id}`).expect(200)).body,
    );
    expect(likersIn(asAlice)).toEqual(['leo', 'kim']);
  });
});
