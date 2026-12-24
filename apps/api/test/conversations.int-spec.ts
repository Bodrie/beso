import {
  apiErrorSchema,
  conversationListSchema,
  conversationSchema,
  markReadResultSchema,
  messageListSchema,
  messageSchema,
  postSchema,
} from '@beso/shared';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import { type CreatedUser, type TestAgent, createUser, login } from './setup/factories.js';

const GHOST = '00000000-0000-7000-8000-000000000000';

describe('conversations', () => {
  let t: TestApp;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let carol: CreatedUser;
  let dave: CreatedUser;
  let aliceAgent: TestAgent;
  let bobAgent: TestAgent;
  let carolAgent: TestAgent;
  let daveAgent: TestAgent;

  const agentFor = async (user: CreatedUser): Promise<TestAgent> => {
    const agent = request.agent(t.server);
    await login(agent, user.email);
    return agent;
  };

  const conversation = async (agent: TestAgent, id: string, status = 200) => {
    const response = await agent.get(`/api/v1/conversations/${id}`).expect(status);
    return status === 200 ? conversationSchema.parse(response.body) : null;
  };

  const list = async (agent: TestAgent) =>
    conversationListSchema.parse((await agent.get('/api/v1/conversations').expect(200)).body);

  const createGroup = async (agent: TestAgent, title: string, memberIds: string[]) =>
    conversationSchema.parse(
      (await agent.post('/api/v1/conversations').send({ title, memberIds }).expect(201)).body,
    );

  const send = async (agent: TestAgent, id: string, content: string) =>
    messageSchema.parse(
      (await agent.post(`/api/v1/conversations/${id}/messages`).send({ content }).expect(201)).body,
    );

  const memberIds = (c: { members: { user: { id: string } }[] }) =>
    c.members.map((m) => m.user.id).toSorted();

  beforeAll(async () => {
    t = await createTestApp();
    [alice, bob, carol, dave] = await Promise.all([
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    [aliceAgent, bobAgent, carolAgent, daveAgent] = await Promise.all([
      agentFor(alice),
      agentFor(bob),
      agentFor(carol),
      agentFor(dave),
    ]);
  });

  afterAll(async () => {
    await t.app.close();
  });

  describe('direct conversations', () => {
    it('exist once per pair and are listed only once something was said', async () => {
      const mine = conversationSchema.parse(
        (await aliceAgent.put(`/api/v1/conversations/direct/${carol.id}`).expect(200)).body,
      );
      expect(mine).toMatchObject({ kind: 'direct', title: null, lastMessage: null });
      expect(memberIds(mine)).toEqual([alice.id, carol.id].toSorted());

      const theirs = conversationSchema.parse(
        (await carolAgent.put(`/api/v1/conversations/direct/${alice.id}`).expect(200)).body,
      );
      expect(theirs.id).toBe(mine.id);

      expect((await list(aliceAgent)).items.map((c) => c.id)).not.toContain(mine.id);
      expect(await conversation(carolAgent, mine.id)).toMatchObject({ id: mine.id });
      await conversation(bobAgent, mine.id, 404);

      await send(aliceAgent, mine.id, 'hi carol');
      expect((await list(aliceAgent)).items[0]).toMatchObject({ id: mine.id, unreadCount: 0 });
      expect((await list(carolAgent)).items[0]).toMatchObject({ id: mine.id, unreadCount: 1 });
    });

    it('treat an upper-case id as the same person (one thread per pair)', async () => {
      const lower = conversationSchema.parse(
        (await aliceAgent.put(`/api/v1/conversations/direct/${bob.id}`).expect(200)).body,
      );
      const upper = conversationSchema.parse(
        (await aliceAgent.put(`/api/v1/conversations/direct/${bob.id.toUpperCase()}`).expect(200))
          .body,
      );
      expect(upper.id).toBe(lower.id);
    });

    it('refuse strangers and malformed ids', async () => {
      await aliceAgent.put(`/api/v1/conversations/direct/${GHOST}`).expect(404);
      const malformed = await aliceAgent.put('/api/v1/conversations/direct/nope').expect(400);
      expect(apiErrorSchema.parse(malformed.body)).toMatchObject({
        code: 'VALIDATION_ERROR',
        fields: { userId: expect.any(String) },
      });
    });
  });

  describe('notes to oneself', () => {
    it('are one thread with one member, where every message is stored once and is read', async () => {
      const notes = conversationSchema.parse(
        (await daveAgent.put(`/api/v1/conversations/direct/${dave.id}`).expect(200)).body,
      );
      expect(notes).toMatchObject({ kind: 'direct', title: null, lastMessage: null });
      expect(memberIds(notes)).toEqual([dave.id]);
      const again = conversationSchema.parse(
        (await daveAgent.put(`/api/v1/conversations/direct/${dave.id}`).expect(200)).body,
      );
      expect(again.id).toBe(notes.id);
      // Like any direct thread: listed once something was said.
      expect((await list(daveAgent)).items.map((c) => c.id)).not.toContain(notes.id);

      const first = await send(daveAgent, notes.id, 'buy milk');
      await send(daveAgent, notes.id, 'call the plumber');
      expect(first).toMatchObject({ senderId: dave.id, content: 'buy milk' });

      const thread = messageListSchema.parse(
        (await daveAgent.get(`/api/v1/conversations/${notes.id}/messages`).expect(200)).body,
      );
      // Nothing comes back as received: two messages written, two rows, both the writer's.
      expect(thread.items.map((message) => message.content)).toEqual([
        'call the plumber',
        'buy milk',
      ]);
      expect(thread.items.every((message) => message.senderId === dave.id)).toBe(true);
      expect((await list(daveAgent)).items[0]).toMatchObject({ id: notes.id, unreadCount: 0 });
      expect(await conversation(daveAgent, notes.id)).toMatchObject({ unreadCount: 0 });
    });

    it("are the writer's alone, and found in the list by their own name", async () => {
      const notes = conversationSchema.parse(
        (await daveAgent.put(`/api/v1/conversations/direct/${dave.id}`).expect(200)).body,
      );
      await conversation(aliceAgent, notes.id, 404);
      await aliceAgent
        .post(`/api/v1/conversations/${notes.id}/messages`)
        .send({ content: 'let me in' })
        .expect(404);
      // Alice's own notes are another thread.
      const hers = conversationSchema.parse(
        (await aliceAgent.put(`/api/v1/conversations/direct/${alice.id}`).expect(200)).body,
      );
      expect(hers.id).not.toBe(notes.id);

      const found = conversationListSchema.parse(
        (
          await daveAgent
            .get(`/api/v1/conversations?q=${encodeURIComponent(dave.username)}`)
            .expect(200)
        ).body,
      );
      expect(found.items.map((c) => c.id)).toContain(notes.id);
    });

    it('can be written to whatever the member lets others do', async () => {
      const loner = await createUser(t.prisma);
      const lonerAgent = await agentFor(loner);
      await lonerAgent
        .patch('/api/v1/users/me/settings')
        .send({ messagesFrom: 'nobody' })
        .expect(200);
      const notes = conversationSchema.parse(
        (await lonerAgent.put(`/api/v1/conversations/direct/${loner.id}`).expect(200)).body,
      );
      await send(lonerAgent, notes.id, 'still mine to write in');
    });
  });

  describe('groups', () => {
    it('are created with the creator and the chosen members, deduplicated, and shown at once', async () => {
      const group = conversationSchema.parse(
        (
          await aliceAgent
            .post('/api/v1/conversations')
            .send({ title: '  Trip  ', memberIds: [bob.id, bob.id, alice.id, carol.id] })
            .expect(201)
        ).body,
      );
      expect(group).toMatchObject({
        kind: 'group',
        title: 'Trip',
        createdById: alice.id,
        // The thread opens on the line about its creation (ADR 0009 amendment 3).
        lastMessage: { kind: 'system', system: { type: 'group_created', title: 'Trip' } },
        unreadCount: 0,
      });
      expect(memberIds(group)).toEqual([alice.id, bob.id, carol.id].toSorted());

      for (const agent of [aliceAgent, bobAgent, carolAgent]) {
        // oxlint-disable-next-line no-await-in-loop -- three small reads, order does not matter
        expect((await list(agent)).items.map((c) => c.id)).toContain(group.id);
      }
      await conversation(daveAgent, group.id, 404);
    });

    it('validate the form', async () => {
      const cases: [Record<string, unknown>, string][] = [
        [{ title: '', memberIds: [bob.id] }, 'title'],
        [{ title: 'x'.repeat(61), memberIds: [bob.id] }, 'title'],
        [{ title: 'Trip', memberIds: [] }, 'memberIds'],
        [{ title: 'Trip', memberIds: ['nope'] }, 'memberIds'],
        [{ title: 'Trip', memberIds: [alice.id] }, 'memberIds'],
        [{ title: 'Trip', memberIds: [GHOST] }, 'memberIds'],
      ];
      for (const [body, field] of cases) {
        // oxlint-disable-next-line no-await-in-loop -- each case is independent and the list is short
        const response = await aliceAgent.post('/api/v1/conversations').send(body).expect(400);
        // Array items are keyed by their index (`memberIds.0`), so match on the prefix.
        const fields = apiErrorSchema.parse(response.body).fields ?? {};
        expect(Object.keys(fields).some((key) => key.startsWith(field))).toBe(true);
      }
    });

    it('let members add people and leave; the last one out deletes the group', async () => {
      const group = await createGroup(aliceAgent, 'Movie night', [bob.id]);
      await send(aliceAgent, group.id, 'Friday?');

      // Only members change the member list.
      await daveAgent
        .post(`/api/v1/conversations/${group.id}/members`)
        .send({ userIds: [dave.id] })
        .expect(404);

      const grown = conversationSchema.parse(
        (
          await bobAgent
            .post(`/api/v1/conversations/${group.id}/members`)
            .send({ userIds: [carol.id, bob.id] })
            .expect(200)
        ).body,
      );
      expect(memberIds(grown)).toEqual([alice.id, bob.id, carol.id].toSorted());
      // Newcomers see the history and owe nothing they have not read.
      expect(await conversation(carolAgent, group.id)).toMatchObject({ unreadCount: 1 });

      const unchanged = conversationSchema.parse(
        (
          await aliceAgent
            .post(`/api/v1/conversations/${group.id}/members`)
            .send({ userIds: [carol.id] })
            .expect(200)
        ).body,
      );
      expect(unchanged.members).toHaveLength(3);

      await carolAgent.delete(`/api/v1/conversations/${group.id}/members/me`).expect(204);
      await conversation(carolAgent, group.id, 404);
      expect((await conversation(aliceAgent, group.id))?.members).toHaveLength(2);

      // Direct conversations have no member list to manage.
      const direct = conversationSchema.parse(
        (await aliceAgent.put(`/api/v1/conversations/direct/${bob.id}`).expect(200)).body,
      );
      await aliceAgent.delete(`/api/v1/conversations/${direct.id}/members/me`).expect(400);
      await aliceAgent
        .post(`/api/v1/conversations/${direct.id}/members`)
        .send({ userIds: [carol.id] })
        .expect(400);

      await bobAgent.delete(`/api/v1/conversations/${group.id}/members/me`).expect(204);
      await aliceAgent.delete(`/api/v1/conversations/${group.id}/members/me`).expect(204);
      await conversation(aliceAgent, group.id, 404);
      expect(await t.prisma.message.count({ where: { conversationId: group.id } })).toBe(0);
    });
  });

  describe('messages and read marks', () => {
    it('page newest first, count unread per member and move read marks forward only', async () => {
      const group = await createGroup(aliceAgent, 'Reading club', [bob.id, carol.id]);
      const sent = [];
      for (const [agent, text] of [
        [aliceAgent, 'a1'],
        [aliceAgent, 'a2'],
        [bobAgent, 'b1'],
        [aliceAgent, 'a3'],
        [bobAgent, 'b2'],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- sequential so createdAt orders them
        sent.push(await send(agent, group.id, text));
      }
      expect((await conversation(carolAgent, group.id))?.unreadCount).toBe(5);
      // Writing counts as reading: Bob wrote last, Alice has Bob's last one waiting.
      expect((await conversation(bobAgent, group.id))?.unreadCount).toBe(0);
      expect((await conversation(aliceAgent, group.id))?.unreadCount).toBe(1);

      const page1 = messageListSchema.parse(
        (await carolAgent.get(`/api/v1/conversations/${group.id}/messages?limit=2`).expect(200))
          .body,
      );
      expect(page1.items.map((m) => m.content)).toEqual(['b2', 'a3']);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = messageListSchema.parse(
        (
          await carolAgent
            .get(`/api/v1/conversations/${group.id}/messages?limit=2&cursor=${page1.nextCursor}`)
            .expect(200)
        ).body,
      );
      expect(page2.items.map((m) => m.content)).toEqual(['b1', 'a2']);
      const page3 = messageListSchema.parse(
        (
          await carolAgent
            .get(`/api/v1/conversations/${group.id}/messages?limit=2&cursor=${page2.nextCursor}`)
            .expect(200)
        ).body,
      );
      // The oldest page ends with the line about the group's creation.
      expect(page3.items.map((m) => [m.content, m.kind])).toEqual([
        ['a1', 'user'],
        ['', 'system'],
      ]);
      expect(page3.nextCursor).toBeNull();

      const read = markReadResultSchema.parse(
        (await carolAgent.post(`/api/v1/conversations/${group.id}/read`).expect(200)).body,
      );
      expect(new Date(read.readAt).getTime()).toBeGreaterThanOrEqual(
        new Date(sent[4]?.createdAt ?? 0).getTime(),
      );
      expect((await conversation(carolAgent, group.id))?.unreadCount).toBe(0);
      const carolAsSeenByAlice = (await conversation(aliceAgent, group.id))?.members.find(
        (m) => m.user.id === carol.id,
      );
      expect(carolAsSeenByAlice?.lastReadAt).toBe(read.readAt);

      // Already caught up: the mark stays where it is.
      const again = markReadResultSchema.parse(
        (await carolAgent.post(`/api/v1/conversations/${group.id}/read`).expect(200)).body,
      );
      expect(again.readAt).toBe(read.readAt);

      await send(aliceAgent, group.id, 'a4');
      expect((await conversation(carolAgent, group.id))?.unreadCount).toBe(1);
    });

    it('keep non-members out and need text or a picture', async () => {
      const group = await createGroup(aliceAgent, 'Private', [bob.id]);
      await daveAgent.get(`/api/v1/conversations/${group.id}/messages`).expect(404);
      await daveAgent
        .post(`/api/v1/conversations/${group.id}/messages`)
        .send({ content: 'hello?' })
        .expect(404);
      await daveAgent.post(`/api/v1/conversations/${group.id}/read`).expect(404);

      const nothing = await aliceAgent
        .post(`/api/v1/conversations/${group.id}/messages`)
        .send({})
        .expect(400);
      expect(apiErrorSchema.parse(nothing.body).fields).toHaveProperty('content');
    });
  });

  describe('shared posts', () => {
    const publish = async (agent: TestAgent, content: string) =>
      postSchema.parse((await agent.post('/api/v1/posts').send({ content }).expect(201)).body);

    const share = async (agent: TestAgent, id: string, body: object) =>
      messageSchema.parse(
        (await agent.post(`/api/v1/conversations/${id}/messages`).send(body).expect(201)).body,
      );

    const thread = async (agent: TestAgent, id: string) =>
      messageListSchema.parse(
        (await agent.get(`/api/v1/conversations/${id}/messages`).expect(200)).body,
      ).items;

    it('go to a chat with or without text and leave a frame once the post is deleted', async () => {
      const group = await createGroup(aliceAgent, 'Reading', [bob.id, carol.id]);
      const post = await publish(carolAgent, 'worth a read');

      const alone = await share(aliceAgent, group.id, { postId: post.id });
      expect(alone).toMatchObject({ content: '', image: null, sharedPost: { id: post.id } });
      const noted = await share(aliceAgent, group.id, { postId: post.id, content: ' look ' });
      expect(noted).toMatchObject({ content: 'look', sharedPost: { id: post.id } });
      expect((await thread(bobAgent, group.id)).slice(0, 2).map((m) => m.sharedPost)).toEqual([
        { id: post.id },
        { id: post.id },
      ]);
      expect((await conversation(bobAgent, group.id))?.lastMessage?.sharedPost).toEqual({
        id: post.id,
      });

      await carolAgent.delete(`/api/v1/posts/${post.id}`).expect(204);
      expect((await thread(bobAgent, group.id)).slice(0, 2)).toMatchObject([
        { id: noted.id, content: 'look', sharedPost: { unavailable: true } },
        { id: alone.id, sharedPost: { unavailable: true } },
      ]);

      const deleted = messageSchema.parse(
        (
          await aliceAgent
            .delete(`/api/v1/conversations/${group.id}/messages/${alone.id}`)
            .expect(200)
        ).body,
      );
      expect(deleted).toMatchObject({ content: '', sharedPost: null });
    });

    it('refuse an unknown post and one kept from the sender by a block', async () => {
      const erin = await createUser(t.prisma);
      const erinAgent = await agentFor(erin);
      const direct = conversationSchema.parse(
        (await aliceAgent.put(`/api/v1/conversations/direct/${dave.id}`).expect(200)).body,
      );

      const unknown = await aliceAgent
        .post(`/api/v1/conversations/${direct.id}/messages`)
        .send({ postId: GHOST })
        .expect(400);
      expect(apiErrorSchema.parse(unknown.body).fields).toEqual({ postId: 'Unknown post' });

      const post = await publish(erinAgent, 'not for alice');
      await erinAgent.put(`/api/v1/users/${alice.id}/block`).expect(204);
      const blocked = await aliceAgent
        .post(`/api/v1/conversations/${direct.id}/messages`)
        .send({ postId: post.id })
        .expect(403);
      expect(apiErrorSchema.parse(blocked.body).code).toBe('BLOCKED');
      // Dave may send it; whoever cannot see it gets the frame from GET /posts/:id instead.
      await share(daveAgent, direct.id, { postId: post.id });
      await aliceAgent.get(`/api/v1/posts/${post.id}`).expect(404);
    });
  });

  describe('replies', () => {
    const post = (agent: TestAgent, id: string, body: object, status = 201) =>
      agent.post(`/api/v1/conversations/${id}/messages`).send(body).expect(status);
    const newest = async (agent: TestAgent, id: string) =>
      messageListSchema.parse(
        (await agent.get(`/api/v1/conversations/${id}/messages`).expect(200)).body,
      ).items[0];

    it('quote the answered message as it is now, and a frame once it is erased', async () => {
      const erin = await createUser(t.prisma);
      const erinAgent = await agentFor(erin);
      const group = await createGroup(aliceAgent, 'Plans', [bob.id, erin.id]);
      const question = await send(bobAgent, group.id, 'Lunch   at one?');
      const reply = messageSchema.parse(
        (await post(aliceAgent, group.id, { content: 'Yes!', replyToId: question.id })).body,
      );
      expect(reply.replyTo).toEqual({
        id: question.id,
        senderId: bob.id,
        excerpt: 'Lunch at one?',
        attachment: null,
        deleted: false,
      });

      await bobAgent
        .patch(`/api/v1/conversations/${group.id}/messages/${question.id}`)
        .send({ content: 'Lunch at two?' })
        .expect(200);
      expect((await newest(erinAgent, group.id))?.replyTo).toMatchObject({
        excerpt: 'Lunch at two?',
      });
      await bobAgent
        .delete(`/api/v1/conversations/${group.id}/messages/${question.id}`)
        .expect(200);
      expect((await newest(erinAgent, group.id))?.replyTo).toMatchObject({
        id: question.id,
        excerpt: '',
        deleted: true,
      });

      const erinSaid = await send(erinAgent, group.id, 'Count me in');
      await post(aliceAgent, group.id, { content: 'Great', replyToId: erinSaid.id });
      await t.prisma.user.delete({ where: { id: erin.id } });
      expect((await newest(aliceAgent, group.id))?.replyTo).toEqual({ unavailable: true });
    });

    it('answer only a living message of the same conversation, and go with a deletion', async () => {
      const [here, elsewhere] = [
        await createGroup(aliceAgent, 'Here', [bob.id]),
        await createGroup(aliceAgent, 'Elsewhere', [bob.id]),
      ];
      const foreign = await send(bobAgent, elsewhere.id, 'Over there');
      const field = async (replyToId: string) =>
        apiErrorSchema.parse(
          (await post(aliceAgent, here.id, { content: 'Hm', replyToId }, 400)).body,
        ).fields?.replyToId;
      expect(await field(foreign.id)).toBe('Not a message of this conversation');
      expect(await field(GHOST)).toBe('Not a message of this conversation');
      const system = (await newest(aliceAgent, here.id))?.id ?? '';
      expect(await field(system)).toBe('Not a message of this conversation');
      const gone = await send(bobAgent, here.id, 'Oops');
      await bobAgent.delete(`/api/v1/conversations/${here.id}/messages/${gone.id}`).expect(200);
      expect(await field(gone.id)).toBe('That message was deleted');

      const kept = await send(bobAgent, here.id, 'Still here');
      const answer = messageSchema.parse(
        (await post(aliceAgent, here.id, { content: 'Noted', replyToId: kept.id })).body,
      );
      const deleted = messageSchema.parse(
        (
          await aliceAgent
            .delete(`/api/v1/conversations/${here.id}/messages/${answer.id}`)
            .expect(200)
        ).body,
      );
      expect(deleted.replyTo).toBeNull();
    });
  });

  describe('muting and searching', () => {
    it('silences a chat for the member who asks, and for nobody else', async () => {
      const group = await createGroup(aliceAgent, 'Loud room', [bob.id, carol.id]);
      const muted = conversationSchema.parse(
        (await bobAgent.put(`/api/v1/conversations/${group.id}/mute`).expect(200)).body,
      );
      expect(muted.muted).toBe(true);
      await bobAgent.put(`/api/v1/conversations/${group.id}/mute`).expect(200);

      // It is on bob's own answers only: the others' say nothing, and no member row carries it.
      expect((await conversation(bobAgent, group.id))?.muted).toBe(true);
      expect((await list(bobAgent)).items.find((row) => row.id === group.id)?.muted).toBe(true);
      expect((await conversation(aliceAgent, group.id))?.muted).toBe(false);
      expect((await list(carolAgent)).items.find((row) => row.id === group.id)?.muted).toBe(false);
      const raw = (await aliceAgent.get(`/api/v1/conversations/${group.id}`).expect(200)).body as {
        members: Record<string, unknown>[];
      };
      expect(raw.members.every((member) => !('muted' in member))).toBe(true);

      // Messages still arrive and are still counted on the chat itself.
      await send(aliceAgent, group.id, 'Anyone there?');
      expect(await conversation(bobAgent, group.id)).toMatchObject({ muted: true, unreadCount: 1 });

      const unmuted = conversationSchema.parse(
        (await bobAgent.delete(`/api/v1/conversations/${group.id}/mute`).expect(200)).body,
      );
      expect(unmuted.muted).toBe(false);
      // Not a member, or no such chat: there is nothing to silence.
      await daveAgent.put(`/api/v1/conversations/${group.id}/mute`).expect(404);
      await aliceAgent.delete(`/api/v1/conversations/${GHOST}/mute`).expect(404);
    });

    it('finds chats by their title and by the other members, in pages', async () => {
      const [owner, zed, yara] = await Promise.all([
        createUser(t.prisma, { name: 'Olive Owner', username: 'olive_owner' }),
        createUser(t.prisma, { name: 'Zed Zebra', username: 'zed_zebra' }),
        createUser(t.prisma, { name: 'Yara Yak', username: 'yy_100%' }),
      ]);
      const ownerAgent = await agentFor(owner);
      const hiking = await createGroup(ownerAgent, 'Hiking club', [zed.id]);
      const books = await createGroup(ownerAgent, 'Book circle', [yara.id]);
      const direct = conversationSchema.parse(
        (await ownerAgent.put(`/api/v1/conversations/direct/${zed.id}`).expect(200)).body,
      );
      await send(ownerAgent, direct.id, 'Hello Zed');
      const found = async (q: string, extra = '') =>
        conversationListSchema.parse(
          (
            await ownerAgent
              .get(`/api/v1/conversations?q=${encodeURIComponent(q)}${extra}`)
              .expect(200)
          ).body,
        );
      const ids = async (q: string) => (await found(q)).items.map((row) => row.id);

      expect(await ids('hik')).toEqual([hiking.id]);
      expect(await ids('  BOOK ')).toEqual([books.id]);
      // By a member's name or username: the direct chat and the group they are in, newest first.
      expect(await ids('zebra')).toEqual([direct.id, hiking.id]);
      expect(await ids('zed_z')).toEqual([direct.id, hiking.id]);
      // One's own name finds nothing, and the wildcards of LIKE are plain characters.
      expect(await ids('olive')).toEqual([]);
      expect(await ids('%')).toEqual([books.id]);
      expect(await ids('_')).toEqual([direct.id, books.id, hiking.id]);
      expect(await ids('')).toHaveLength(3);

      const first = await found('zebra', '&limit=1');
      expect(first.items.map((row) => row.id)).toEqual([direct.id]);
      const second = await found('zebra', `&limit=1&cursor=${first.nextCursor}`);
      expect(second.items.map((row) => row.id)).toEqual([hiking.id]);
      expect(second.nextCursor).toBeNull();

      const tooLong = await ownerAgent.get(`/api/v1/conversations?q=${'x'.repeat(51)}`).expect(400);
      expect(apiErrorSchema.parse(tooLong.body).fields?.q).toEqual(expect.any(String));
    });
  });

  describe('roles at one moment', () => {
    it('never leaves a group without an admin when two admins demote each other at once', async () => {
      // Audit 2026-12-18: each read two admins before either wrote, and both went through.
      const role = (agent: TestAgent, id: string, userId: string) =>
        agent.put(`/api/v1/conversations/${id}/members/${userId}/role`).send({ role: 'member' });
      for (let round = 0; round < 3; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one group after the other
        const group = await createGroup(aliceAgent, `Twin admins ${round}`, [bob.id, carol.id]);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await aliceAgent
          .put(`/api/v1/conversations/${group.id}/members/${bob.id}/role`)
          .send({ role: 'admin' })
          .expect(200);
        // oxlint-disable-next-line no-await-in-loop -- as above
        const answers = await Promise.all([
          role(aliceAgent, group.id, bob.id),
          role(bobAgent, group.id, alice.id),
        ]);
        // Whoever was demoted first is no admin by the time the other's demotion is read.
        expect(answers.map((answer) => answer.status).toSorted((a, b) => a - b)).toEqual([
          200, 403,
        ]);
        // oxlint-disable-next-line no-await-in-loop -- as above
        const admins = await t.prisma.conversationMember.count({
          where: { conversationId: group.id, role: 'admin' },
        });
        expect(admins).toBe(1);
      }
    });
  });
});
