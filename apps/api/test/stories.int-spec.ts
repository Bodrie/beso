import {
  SOCKET_EVENTS,
  accountExportSchema,
  adminReportListSchema,
  apiErrorSchema,
  conversationSchema,
  messageSchema,
  storyNewPayloadSchema,
  uploadResponseSchema,
  userListSchema,
} from '@beso/shared';
import { achievementListSchema } from '@beso/shared/achievements';
import {
  STORY_MAX_ACTIVE,
  type Story,
  type StoryGroup,
  storyFeedSchema,
  storyGroupSchema,
  storySchema,
} from '@beso/shared/stories';
import sharp from 'sharp';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { JobsService } from '../src/jobs/jobs.service.js';
import { type TestApp, createTestApp } from './setup/app.js';
import { type CreatedUser, type TestAgent, createUser, login } from './setup/factories.js';
import { collectUntil, connect, connected, sessionFor } from './setup/sockets.js';

async function agentFor(t: TestApp, user: CreatedUser): Promise<TestAgent> {
  const agent = request.agent(t.server);
  await login(agent, user.email);
  return agent;
}

const png = (width = 900, height = 1200): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: '#2266aa' } })
    .png()
    .toBuffer();

const share = async (agent: TestAgent, body: Record<string, unknown>): Promise<Story> =>
  storySchema.parse((await agent.post('/api/v1/stories').send(body).expect(201)).body);

const feed = async (agent: TestAgent): Promise<StoryGroup[]> =>
  storyFeedSchema.parse((await agent.get('/api/v1/stories/feed').expect(200)).body).items;

const storiesOf = async (agent: TestAgent, user: CreatedUser): Promise<StoryGroup> =>
  storyGroupSchema.parse((await agent.get(`/api/v1/users/${user.id}/stories`).expect(200)).body);

const badges = async (agent: TestAgent, user: CreatedUser): Promise<string[]> =>
  achievementListSchema
    .parse((await agent.get(`/api/v1/users/${user.id}/achievements`).expect(200)).body)
    .items.map((item) => item.key);

const DAY_MS = 24 * 60 * 60 * 1000;
const MISSING = '01a13ed6-d3ec-71cb-b39f-fbc256a29300';

describe('stories (ADR 0026)', () => {
  let t: TestApp;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let carol: CreatedUser;
  let aliceAgent: TestAgent;
  let bobAgent: TestAgent;
  let carolAgent: TestAgent;

  beforeAll(async () => {
    t = await createTestApp();
    alice = await createUser(t.prisma, { username: 'alice' });
    bob = await createUser(t.prisma, { username: 'bob' });
    carol = await createUser(t.prisma, { username: 'carol' });
    aliceAgent = await agentFor(t, alice);
    bobAgent = await agentFor(t, bob);
    carolAgent = await agentFor(t, carol);
  });

  // The same three members every time: bob and carol follow alice, nobody has a story.
  beforeEach(async () => {
    await t.prisma.$transaction([
      t.prisma.report.deleteMany(),
      t.prisma.message.deleteMany(),
      t.prisma.conversation.deleteMany(),
      t.prisma.story.deleteMany(),
      t.prisma.block.deleteMany(),
      t.prisma.mute.deleteMany(),
      t.prisma.followRequest.deleteMany(),
      t.prisma.follow.deleteMany(),
      t.prisma.userAchievement.deleteMany(),
      t.prisma.user.updateMany({ data: { isPrivate: false, settings: {} } }),
    ]);
    await bobAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
    await carolAgent.put(`/api/v1/users/${alice.id}/follow`).expect(200);
  });

  afterAll(async () => {
    await t.app.close();
  });

  /**
   * A story put straight into the table, for tests that are not about sharing one: the route
   * takes thirty a minute from one address, and every agent here has the same.
   */
  const plant = async (user: CreatedUser, text: string): Promise<Story> => {
    const row = await t.prisma.story.create({
      data: {
        userId: user.id,
        text,
        background: 'ocean',
        expiresAt: new Date(Date.now() + DAY_MS),
      },
    });
    const group = await storiesOf(await agentFor(t, user), user);
    const story = group.stories.find((item) => item.id === row.id);
    if (!story) throw new Error('The planted story is not showing');
    return story;
  };

  /** Moves a story's whole day into the past, as if it had been shared `hours` ago. */
  const age = (story: Story, hours: number) =>
    t.prisma.story.update({
      where: { id: story.id },
      data: {
        createdAt: new Date(Date.now() - hours * 60 * 60 * 1000),
        expiresAt: new Date(Date.now() - hours * 60 * 60 * 1000 + DAY_MS),
      },
    });

  it('shares words on a ground, or a picture framed 9:16, for a day', async () => {
    const before = Date.now();
    const words = await share(aliceAgent, { text: '  Morning swim  ', background: 'sunset' });
    expect(words).toMatchObject({
      text: 'Morning swim',
      background: 'sunset',
      image: null,
      seen: true,
      views: 0,
      author: { username: 'alice' },
    });
    expect(Date.parse(words.expiresAt) - Date.parse(words.createdAt)).toBe(DAY_MS);
    expect(Date.parse(words.createdAt)).toBeGreaterThanOrEqual(before - 1000);
    // Words alone get a ground when none was chosen.
    expect((await share(aliceAgent, { text: 'Plain' })).background).toBe('ocean');

    const upload = uploadResponseSchema.parse(
      (
        await aliceAgent
          .post('/api/v1/uploads?kind=story')
          .attach('file', await png(), 'sea.png')
          .expect(201)
      ).body,
    );
    expect(upload).toMatchObject({ width: 1080, height: 1920 });
    // The file goes after a day, so no shared cache may keep it, and a browser only briefly.
    const served = await aliceAgent.get(new URL(upload.url).pathname).expect(200);
    expect(served.headers['cache-control']).toBe('private, max-age=3600');
    const picture = await share(aliceAgent, { imageKey: upload.key, text: 'The sea' });
    expect(picture).toMatchObject({
      text: 'The sea',
      background: null,
      image: { url: upload.url, width: 1080, height: 1920 },
    });

    // The same upload is one story, and somebody else's upload is nobody's story.
    const again = await aliceAgent
      .post('/api/v1/stories')
      .send({ imageKey: upload.key })
      .expect(400);
    expect(apiErrorSchema.parse(again.body).fields).toEqual({
      imageKey: 'This picture is a story already',
    });
    await bobAgent.post('/api/v1/stories').send({ imageKey: upload.key }).expect(400);

    // Nothing to show is refused, and so is a ground under a picture or too many words.
    const empty = await aliceAgent.post('/api/v1/stories').send({ text: '   ' }).expect(400);
    expect(apiErrorSchema.parse(empty.body).fields).toEqual({
      text: 'Add a picture or write something',
    });
    await aliceAgent
      .post('/api/v1/stories')
      .send({ text: 'x'.repeat(201) })
      .expect(400);
    await aliceAgent
      .post('/api/v1/stories')
      .send({ imageKey: upload.key, background: 'plum' })
      .expect(400);
    await request(t.server).post('/api/v1/stories').send({ text: 'Hi' }).expect(401);
    await request(t.server).get('/api/v1/stories/feed').expect(401);
  });

  it('caps how many stories a member has showing at once', async () => {
    await t.prisma.story.createMany({
      data: Array.from({ length: STORY_MAX_ACTIVE }, (_, index) => ({
        userId: alice.id,
        text: `Story ${index}`,
        background: 'ocean',
        expiresAt: new Date(Date.now() + DAY_MS),
      })),
    });
    const full = await aliceAgent.post('/api/v1/stories').send({ text: 'One more' }).expect(400);
    expect(apiErrorSchema.parse(full.body).message).toMatch(/^You have 20 stories showing/);

    // One that ended makes room.
    const [first] = await t.prisma.story.findMany({ take: 1, select: { id: true } });
    await t.prisma.story.update({
      where: { id: first?.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await share(aliceAgent, { text: 'One more' });
  });

  it('lines up the row above the feed: your own, then the unseen, then the seen', async () => {
    await carolAgent.put(`/api/v1/users/${bob.id}/follow`).expect(200);
    const first = await plant(alice, 'Alice, first');
    const second = await plant(alice, 'Alice, second');
    await age(first, 3);
    await age(second, 2);
    await age(await plant(bob, 'Bob'), 1);
    const own = await plant(carol, 'Carol');
    await age(own, 5);

    // Carol follows both: hers first whatever its age, then the newest unseen.
    const row = await feed(carolAgent);
    expect(row.map((group) => group.user.username)).toEqual(['carol', 'bob', 'alice']);
    expect(row[0]).toMatchObject({ seen: true, canReply: false });
    expect(row[0]?.stories[0]).toMatchObject({ seen: true, views: 0 });
    // A member's stories read in the order they were shared; nobody else sees the count.
    expect(row[2]?.stories.map((story) => story.text)).toEqual(['Alice, first', 'Alice, second']);
    expect(row[2]).toMatchObject({ seen: false, canReply: true });
    expect(row[2]?.stories[0]).toMatchObject({ seen: false, views: null });

    // Opening one of two leaves the group unseen; opening both moves it behind the unseen.
    await carolAgent.post(`/api/v1/stories/${first.id}/view`).expect(204);
    expect((await feed(carolAgent)).map((group) => group.seen)).toEqual([true, false, false]);
    await carolAgent.post(`/api/v1/stories/${second.id}/view`).expect(204);
    const after = await feed(carolAgent);
    expect(after.map((group) => group.user.username)).toEqual(['carol', 'bob', 'alice']);
    expect(after[2]).toMatchObject({ seen: true });

    // A new story from someone whose stories were all seen: unseen again and in front of bob,
    // whose story is older, with the marks of the old ones kept so a viewer starts at the new.
    await plant(alice, 'Alice, third');
    const again = await feed(carolAgent);
    expect(again.map((group) => [group.user.username, group.seen])).toEqual([
      ['carol', true],
      ['alice', false],
      ['bob', false],
    ]);
    expect(again[1]?.stories.map((story) => story.seen)).toEqual([true, true, false]);

    // Bob follows alice only; alice follows nobody and sees her own.
    expect((await feed(bobAgent)).map((group) => group.user.username)).toEqual(['bob', 'alice']);
    expect((await feed(aliceAgent)).map((group) => group.user.username)).toEqual(['alice']);
    // A muted member leaves the row; their profile still shows the stories.
    await carolAgent.put(`/api/v1/users/${bob.id}/mute`).expect(204);
    expect((await feed(carolAgent)).map((group) => group.user.username)).toEqual([
      'carol',
      'alice',
    ]);
    expect((await storiesOf(carolAgent, bob)).stories).toHaveLength(1);
  });

  it('counts a view once, never the author’s own, and shows the author who opened it', async () => {
    const story = await plant(alice, 'Who is there?');

    await bobAgent.post(`/api/v1/stories/${story.id}/view`).expect(204);
    await bobAgent.post(`/api/v1/stories/${story.id}/view`).expect(204);
    await aliceAgent.post(`/api/v1/stories/${story.id}/view`).expect(204);
    await carolAgent.post(`/api/v1/stories/${story.id}/view`).expect(204);

    const mine = await storiesOf(aliceAgent, alice);
    expect(mine.stories[0]).toMatchObject({ views: 2, seen: true });
    const viewers = userListSchema.parse(
      (await aliceAgent.get(`/api/v1/stories/${story.id}/viewers`).expect(200)).body,
    );
    expect(viewers.items.map((user) => user.username)).toEqual(['carol', 'bob']);
    expect(viewers.items[0]).toMatchObject({ followsMe: true, followedByMe: false });
    const page = userListSchema.parse(
      (await aliceAgent.get(`/api/v1/stories/${story.id}/viewers?limit=1`).expect(200)).body,
    );
    expect(page.items.map((user) => user.username)).toEqual(['carol']);
    const rest = await aliceAgent
      .get(`/api/v1/stories/${story.id}/viewers?limit=1&cursor=${page.nextCursor}`)
      .expect(200);
    expect(userListSchema.parse(rest.body).items.map((user) => user.username)).toEqual(['bob']);

    // The list is the author's alone: to a viewer it is not there.
    await bobAgent.get(`/api/v1/stories/${story.id}/viewers`).expect(404);
    expect((await storiesOf(bobAgent, alice)).stories[0]).toMatchObject({
      views: null,
      seen: true,
    });
  });

  it('shows a story to whoever may read the author’s posts, and to nobody else', async () => {
    const story = await plant(alice, 'For my readers');
    // Dave follows nobody: an open account's stories are on its profile for him too.
    const dave = await createUser(t.prisma);
    const daveAgent = await agentFor(t, dave);
    expect((await storiesOf(daveAgent, alice)).stories).toHaveLength(1);
    expect(await feed(daveAgent)).toEqual([]);
    await daveAgent.post(`/api/v1/stories/${story.id}/view`).expect(204);

    // A private account's are for its followers (ADR 0025).
    await aliceAgent.put('/api/v1/users/me/private').expect(200);
    expect(await storiesOf(daveAgent, alice)).toMatchObject({ stories: [], canReply: false });
    await daveAgent.post(`/api/v1/stories/${story.id}/view`).expect(404);
    expect((await storiesOf(bobAgent, alice)).stories).toHaveLength(1);

    // Across a block there is none, either way, and the row loses the member.
    await aliceAgent.put(`/api/v1/users/${bob.id}/block`).expect(204);
    expect((await storiesOf(bobAgent, alice)).stories).toEqual([]);
    await bobAgent.post(`/api/v1/stories/${story.id}/view`).expect(404);
    expect(await feed(bobAgent)).toEqual([]);

    await aliceAgent.get(`/api/v1/users/${MISSING}/stories`).expect(404);
    await carolAgent.post(`/api/v1/stories/${MISSING}/view`).expect(404);
  });

  it('ends a story after its day: gone at once from every read, cleared by the frequent job', async () => {
    const upload = uploadResponseSchema.parse(
      (
        await aliceAgent
          .post('/api/v1/uploads?kind=story')
          .attach('file', await png(), 'sea.png')
          .expect(201)
      ).body,
    );
    const story = await share(aliceAgent, { imageKey: upload.key, text: 'Gone tomorrow' });
    const fresh = await share(aliceAgent, { text: 'Still here' });
    await bobAgent.post(`/api/v1/stories/${story.id}/view`).expect(204);
    await age(story, 25);

    // Before any job ran: not in the row, not on the profile, not to be opened or listed.
    expect((await feed(bobAgent))[0]?.stories.map((item) => item.id)).toEqual([fresh.id]);
    expect((await storiesOf(aliceAgent, alice)).stories.map((item) => item.id)).toEqual([fresh.id]);
    await carolAgent.post(`/api/v1/stories/${story.id}/view`).expect(404);
    await aliceAgent.get(`/api/v1/stories/${story.id}/viewers`).expect(404);

    const jobs = t.app.get(JobsService);
    await jobs.runFrequent(new Date());
    // The row stays for the badges; its picture, its words and who saw it are gone.
    const row = await t.prisma.story.findUniqueOrThrow({ where: { id: story.id } });
    expect(row).toMatchObject({ imageKey: null, text: null, background: null });
    expect(row.clearedAt).not.toBeNull();
    expect(await t.prisma.storyView.count({ where: { storyId: story.id } })).toBe(0);
    expect(await t.prisma.upload.count({ where: { key: upload.key } })).toBe(0);
    await aliceAgent.get(new URL(upload.url).pathname).expect(404);
    // The one still showing is untouched, and a second run finds nothing to do.
    await jobs.runFrequent(new Date());
    expect((await storiesOf(aliceAgent, alice)).stories.map((item) => item.id)).toEqual([fresh.id]);
    expect(await t.prisma.story.count({ where: { userId: alice.id } })).toBe(2);
  });

  it('lets the author take a story down, picture and all, and nobody else', async () => {
    const upload = uploadResponseSchema.parse(
      (
        await aliceAgent
          .post('/api/v1/uploads?kind=story')
          .attach('file', await png(), 'sea.png')
          .expect(201)
      ).body,
    );
    const story = await share(aliceAgent, { imageKey: upload.key });

    await bobAgent.delete(`/api/v1/stories/${story.id}`).expect(403);
    await aliceAgent.delete(`/api/v1/stories/${story.id}`).expect(204);
    await aliceAgent.delete(`/api/v1/stories/${story.id}`).expect(404);
    expect(await t.prisma.story.count()).toBe(0);
    await aliceAgent.get(new URL(upload.url).pathname).expect(404);
    expect(await feed(bobAgent)).toEqual([]);
  });

  it('answers a story in the direct chat with its author, as a message that shows it', async () => {
    const story = await share(aliceAgent, { text: 'Ask me anything', background: 'forest' });
    const chat = conversationSchema.parse(
      (await bobAgent.put(`/api/v1/conversations/direct/${alice.id}`).expect(200)).body,
    );
    const send = (agent: TestAgent, conversationId: string, body: Record<string, unknown>) =>
      agent.post(`/api/v1/conversations/${conversationId}/messages`).send(body);

    const answer = messageSchema.parse(
      (
        await send(bobAgent, chat.id, { content: 'What is your sea?', storyId: story.id }).expect(
          201,
        )
      ).body,
    );
    expect(answer.story).toEqual({
      id: story.id,
      image: null,
      text: 'Ask me anything',
      background: 'forest',
      expiresAt: story.expiresAt,
    });
    // Alice reads the same in the thread.
    const thread = await aliceAgent.get(`/api/v1/conversations/${chat.id}/messages`).expect(200);
    expect(messageSchema.parse(thread.body.items[0]).story).toMatchObject({ id: story.id });

    // Words alone; in the chat with the author; a story of hers, not one's own.
    await send(bobAgent, chat.id, { storyId: story.id }).expect(400);
    const withCarol = conversationSchema.parse(
      (await bobAgent.put(`/api/v1/conversations/direct/${carol.id}`).expect(200)).body,
    );
    const elsewhere = await send(bobAgent, withCarol.id, {
      content: 'Look',
      storyId: story.id,
    }).expect(400);
    expect(apiErrorSchema.parse(elsewhere.body).fields).toEqual({
      storyId: 'A story is answered in the chat with its author',
    });
    await send(aliceAgent, chat.id, { content: 'To myself', storyId: story.id }).expect(400);

    // Once the day is over the message keeps its frame, and nothing new can cite the story.
    await age(story, 25);
    const later = await aliceAgent.get(`/api/v1/conversations/${chat.id}/messages`).expect(200);
    expect(messageSchema.parse(later.body.items.at(-1)).story).toEqual({ unavailable: true });
    const late = await send(bobAgent, chat.id, {
      content: 'Too late',
      storyId: story.id,
    }).expect(400);
    expect(apiErrorSchema.parse(late.body).fields).toEqual({
      storyId: 'This story is no longer available',
    });
    // Taken down, the frame is all that is left as well.
    await aliceAgent.delete(`/api/v1/stories/${story.id}`).expect(204);
    const gone = await bobAgent.get(`/api/v1/conversations/${chat.id}/messages`).expect(200);
    expect(messageSchema.parse(gone.body.items.at(-1)).story).toEqual({ unavailable: true });
  });

  it('says in the row whether the member takes an answer (R23)', async () => {
    await plant(alice, 'No replies, please');
    expect((await feed(bobAgent))[0]).toMatchObject({ canReply: true });

    await aliceAgent
      .patch('/api/v1/users/me/settings')
      .send({ messagesFrom: 'nobody' })
      .expect(200);
    expect((await feed(bobAgent))[0]).toMatchObject({ canReply: false });
    expect(await storiesOf(bobAgent, alice)).toMatchObject({ canReply: false });
  });

  it('takes a report of a story to the queue, where an admin can take it down', async () => {
    await t.prisma.user.update({ where: { id: carol.id }, data: { role: 'admin' } });
    const adminAgent = await agentFor(t, carol);
    const story = await plant(alice, 'Something off');

    await bobAgent
      .post('/api/v1/reports')
      .send({ targetType: 'story', targetId: story.id, reason: 'spam' })
      .expect(201);
    await aliceAgent
      .post('/api/v1/reports')
      .send({ targetType: 'story', targetId: story.id, reason: 'spam' })
      .expect(400);

    const queue = adminReportListSchema.parse(
      (await adminAgent.get('/api/v1/admin/reports').expect(200)).body,
    );
    expect(queue.items[0]?.target).toMatchObject({
      type: 'story',
      id: story.id,
      gone: false,
      excerpt: 'Something off',
      imageUrl: null,
      member: { username: 'alice' },
    });

    await bobAgent.delete(`/api/v1/admin/stories/${story.id}`).expect(403);
    await adminAgent.delete(`/api/v1/admin/stories/${story.id}`).expect(204);
    expect(await t.prisma.story.count()).toBe(0);
    expect(await t.prisma.adminAction.count({ where: { action: 'story_deleted' } })).toBe(1);
    const after = adminReportListSchema.parse(
      (await adminAgent.get('/api/v1/admin/reports').expect(200)).body,
    );
    expect(after.items[0]?.target).toMatchObject({ type: 'story', gone: true });
    // What is gone cannot be reported any more.
    await bobAgent
      .post('/api/v1/reports')
      .send({ targetType: 'story', targetId: story.id, reason: 'other' })
      .expect(404);
    await t.prisma.user.update({ where: { id: carol.id }, data: { role: 'member' } });
  });

  it('awards the story badges, counting stories whose day is over too', async () => {
    const first = await share(aliceAgent, { text: 'One' });
    expect(await badges(aliceAgent, alice)).toContain('first-story');

    // Nine more, eight of them long over and cleared: ten rows are ten stories.
    await t.prisma.story.createMany({
      data: Array.from({ length: 8 }, () => ({
        userId: alice.id,
        createdAt: new Date(Date.now() - 3 * DAY_MS),
        expiresAt: new Date(Date.now() - 2 * DAY_MS),
        clearedAt: new Date(Date.now() - 2 * DAY_MS),
      })),
    });
    expect(await badges(aliceAgent, alice)).not.toContain('stories-10');
    await share(aliceAgent, { text: 'Ten' });
    expect(await badges(aliceAgent, alice)).toContain('stories-10');

    // Must-see: twenty members opened one story. Nineteen are there; bob is the twentieth.
    const crowd = await Promise.all(Array.from({ length: 19 }, () => createUser(t.prisma)));
    await t.prisma.storyView.createMany({
      data: crowd.map((member) => ({ storyId: first.id, viewerId: member.id })),
    });
    expect(await badges(aliceAgent, alice)).not.toContain('must-see');
    await bobAgent.post(`/api/v1/stories/${first.id}/view`).expect(204);
    expect(await badges(aliceAgent, alice)).toContain('must-see');
  });

  it('puts the stories and the views into the export', async () => {
    const story = await plant(alice, 'Kept for a day');
    await bobAgent.post(`/api/v1/stories/${story.id}/view`).expect(204);

    const mine = accountExportSchema.parse(
      (await aliceAgent.get('/api/v1/users/me/export').expect(200)).body,
    );
    expect(mine.stories).toEqual([
      {
        id: story.id,
        text: 'Kept for a day',
        imageUrl: null,
        createdAt: story.createdAt,
        expiresAt: story.expiresAt,
      },
    ]);
    const his = accountExportSchema.parse(
      (await bobAgent.get('/api/v1/users/me/export').expect(200)).body,
    );
    expect(his.storyViews.map((view) => view.storyId)).toEqual([story.id]);
    expect(his.stories).toEqual([]);
  });
});

describe('a new story is announced to the rows it belongs in (ADR 0026)', () => {
  let t: TestApp;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await t.app.close();
  });

  async function member(): Promise<{ user: CreatedUser; agent: TestAgent; socket: Socket }> {
    const user = await createUser(t.prisma);
    const { agent, token } = await sessionFor(t, user);
    const socket = connect(t, { token });
    sockets.push(socket);
    await connected(socket);
    return { user, agent, socket };
  }

  it('tells the author’s own tabs and the followers who may open it, and nobody else', async () => {
    const author = await member();
    const follower = await member();
    const muter = await member(); // follows the author, muted them
    const blocked = await member(); // followed the author, who then blocked them
    const stranger = await member();
    for (const one of [follower, muter, blocked]) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of setup calls
      await one.agent.put(`/api/v1/users/${author.user.id}/follow`).expect(200);
    }
    await muter.agent.put(`/api/v1/users/${author.user.id}/mute`).expect(204);
    await author.agent.put(`/api/v1/users/${blocked.user.id}/block`).expect(204);

    // What each socket was told while the story was shared, plus a moment for a stray push.
    const watched = [author, follower, muter, blocked, stranger];
    const shared = author.agent.post('/api/v1/stories').send({ text: 'Today only' }).expect(201);
    const done = shared.then(() => new Promise((resolve) => setTimeout(resolve, 200)));
    const told = await Promise.all(
      watched.map(({ socket }) => collectUntil<unknown>(socket, SOCKET_EVENTS.storyNew, done)),
    );

    // Whose story it is, nothing of the story: what a member sees of it is their own read.
    const announcement = [storyNewPayloadSchema.parse({ userId: author.user.id })];
    expect(told).toEqual([announcement, announcement, [], [], []]);
  });
});
