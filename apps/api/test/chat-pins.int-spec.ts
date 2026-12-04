import {
  MESSAGES_THROUGH_MAX,
  apiErrorSchema,
  conversationSchema,
  messageListSchema,
  messageSchema,
} from '@beso/shared';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import { type CreatedUser, type TestAgent, createUser, login } from './setup/factories.js';

const GHOST = '00000000-0000-7000-8000-000000000000';

/** Pinning a message, one message by id, searching a chat and jumping far back (R24). */
describe('chat pins and search', () => {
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
  const conversation = async (agent: TestAgent, id: string) =>
    conversationSchema.parse((await agent.get(`/api/v1/conversations/${id}`).expect(200)).body);
  const direct = async (agent: TestAgent, userId: string) =>
    conversationSchema.parse(
      (await agent.put(`/api/v1/conversations/direct/${userId}`).expect(200)).body,
    );
  const createGroup = async (agent: TestAgent, title: string, memberIds: string[]) =>
    conversationSchema.parse(
      (await agent.post('/api/v1/conversations').send({ title, memberIds }).expect(201)).body,
    );
  const send = async (agent: TestAgent, id: string, content: string) =>
    messageSchema.parse(
      (await agent.post(`/api/v1/conversations/${id}/messages`).send({ content }).expect(201)).body,
    );
  const history = async (agent: TestAgent, id: string, query = '') =>
    messageListSchema.parse(
      (await agent.get(`/api/v1/conversations/${id}/messages${query}`).expect(200)).body,
    );
  const pin = (agent: TestAgent, id: string, messageId: string) =>
    agent.put(`/api/v1/conversations/${id}/messages/${messageId}/pin`);
  const unpin = (agent: TestAgent, id: string) => agent.delete(`/api/v1/conversations/${id}/pin`);
  const systemLines = async (agent: TestAgent, id: string) =>
    (await history(agent, id)).items.flatMap((message) =>
      message.system ? [`${message.system.type} by ${message.system.actor.id}`] : [],
    );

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

  it('pins one message in a direct chat for both sides, with a line that says who did it', async () => {
    const chat = await direct(aliceAgent, bob.id);
    const first = await send(aliceAgent, chat.id, 'The address is 12 Oak Street');
    const second = await send(bobAgent, chat.id, 'Saturday at ten');
    expect((await conversation(aliceAgent, chat.id)).pinnedMessageId).toBeNull();

    // Either side may pin, and whose message it is does not matter.
    const pinned = conversationSchema.parse(
      (await pin(bobAgent, chat.id, first.id).expect(200)).body,
    );
    expect(pinned.pinnedMessageId).toBe(first.id);
    expect(pinned.lastMessage?.system).toMatchObject({ type: 'pinned', actor: { id: bob.id } });
    expect((await conversation(aliceAgent, chat.id)).pinnedMessageId).toBe(first.id);
    // The same pin again changes nothing and says nothing.
    await pin(aliceAgent, chat.id, first.id).expect(200);
    expect(await systemLines(aliceAgent, chat.id)).toEqual([`pinned by ${bob.id}`]);

    // Another pin takes its place; taking it off leaves none, once.
    await pin(aliceAgent, chat.id, second.id).expect(200);
    expect((await conversation(bobAgent, chat.id)).pinnedMessageId).toBe(second.id);
    const off = conversationSchema.parse((await unpin(bobAgent, chat.id).expect(200)).body);
    expect(off.pinnedMessageId).toBeNull();
    await unpin(bobAgent, chat.id).expect(200);
    expect(await systemLines(aliceAgent, chat.id)).toEqual([
      `unpinned by ${bob.id}`,
      `pinned by ${alice.id}`,
      `pinned by ${bob.id}`,
    ]);

    // A message that is taken back is not kept in view.
    await pin(aliceAgent, chat.id, first.id).expect(200);
    await aliceAgent.delete(`/api/v1/conversations/${chat.id}/messages/${first.id}`).expect(200);
    expect((await conversation(bobAgent, chat.id)).pinnedMessageId).toBeNull();
  });

  it('leaves a group’s pin to its admins, and refuses what cannot be pinned', async () => {
    const group = await createGroup(aliceAgent, 'Trip', [bob.id, carol.id]);
    const other = await createGroup(aliceAgent, 'Elsewhere', [bob.id]);
    const message = await send(bobAgent, group.id, 'Meet at the station');
    const foreign = await send(bobAgent, other.id, 'Over there');

    const refused = await pin(bobAgent, group.id, message.id).expect(403);
    expect(apiErrorSchema.parse(refused.body).message).toBe('Only group admins can pin a message');
    await pin(aliceAgent, group.id, message.id).expect(200);
    await unpin(bobAgent, group.id).expect(403);
    expect((await conversation(carolAgent, group.id)).pinnedMessageId).toBe(message.id);

    // Not of this chat, not a member's message, gone, or not the caller's chat at all.
    await pin(aliceAgent, group.id, foreign.id).expect(404);
    await pin(aliceAgent, group.id, GHOST).expect(404);
    const line = (await history(aliceAgent, group.id)).items.find((item) => item.kind === 'system');
    await pin(aliceAgent, group.id, line?.id ?? GHOST).expect(400);
    const gone = await send(bobAgent, group.id, 'Oops');
    await bobAgent.delete(`/api/v1/conversations/${group.id}/messages/${gone.id}`).expect(200);
    await pin(aliceAgent, group.id, gone.id).expect(400);
    await pin(daveAgent, group.id, message.id).expect(404);
    await unpin(daveAgent, group.id).expect(404);

    // One message by its id, for members only.
    const one = messageSchema.parse(
      (await carolAgent.get(`/api/v1/conversations/${group.id}/messages/${message.id}`).expect(200))
        .body,
    );
    expect(one).toMatchObject({ id: message.id, content: 'Meet at the station' });
    await carolAgent.get(`/api/v1/conversations/${group.id}/messages/${foreign.id}`).expect(404);
    await daveAgent.get(`/api/v1/conversations/${group.id}/messages/${message.id}`).expect(404);
  });

  it('finds the messages of a chat that contain the words, newest first', async () => {
    const group = await createGroup(aliceAgent, 'Meals', [bob.id]);
    const lunch = await send(aliceAgent, group.id, 'Lunch at noon?');
    await send(bobAgent, group.id, 'Dinner instead');
    const again = await send(bobAgent, group.id, 'ok, LUNCH tomorrow, 100% sure');
    const taken = await send(bobAgent, group.id, 'lunch never');
    await bobAgent.delete(`/api/v1/conversations/${group.id}/messages/${taken.id}`).expect(200);
    const found = async (q: string, extra = '') =>
      messageListSchema.parse(
        (
          await aliceAgent
            .get(
              `/api/v1/conversations/${group.id}/messages/search?q=${encodeURIComponent(q)}${extra}`,
            )
            .expect(200)
        ).body,
      );

    // Whatever the case; not the deleted one, and no system line ("created the group").
    expect((await found('lunch')).items.map((item) => item.id)).toEqual([again.id, lunch.id]);
    expect((await found('created')).items).toEqual([]);
    // The wildcards of LIKE are plain characters.
    expect((await found('100%')).items.map((item) => item.id)).toEqual([again.id]);
    expect((await found('1_0')).items).toEqual([]);

    const first = await found('lunch', '&limit=1');
    expect(first.items.map((item) => item.id)).toEqual([again.id]);
    const rest = await found('lunch', `&limit=1&cursor=${first.nextCursor}`);
    expect(rest.items.map((item) => item.id)).toEqual([lunch.id]);
    expect(rest.nextCursor).toBeNull();

    const short = await aliceAgent
      .get(`/api/v1/conversations/${group.id}/messages/search?q=a`)
      .expect(400);
    expect(apiErrorSchema.parse(short.body).fields).toHaveProperty('q');
    await daveAgent.get(`/api/v1/conversations/${group.id}/messages/search?q=lunch`).expect(404);
  });

  it('answers everything back to one message at once, so a thread can jump there', async () => {
    const chat = await direct(carolAgent, dave.id);
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute));
    await t.prisma.message.createMany({
      data: Array.from({ length: 30 }, (_, index) => ({
        conversationId: chat.id,
        senderId: index % 2 === 0 ? carol.id : dave.id,
        content: `Message ${index + 1}`,
        createdAt: at(index + 1),
      })),
    });
    const all = await t.prisma.message.findMany({
      where: { conversationId: chat.id },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    const idOf = (n: number) => all[n - 1]?.id ?? GHOST;
    const numbers = (items: { content: string }[]) =>
      items.map((item) => Number(item.content.replace('Message ', '')));

    const newest = await history(carolAgent, chat.id);
    expect(numbers(newest.items)).toEqual(Array.from({ length: 20 }, (_, index) => 30 - index));

    // From where the thread stands back to message 3, itself included, in one answer.
    const jump = await history(
      carolAgent,
      chat.id,
      `?cursor=${newest.nextCursor}&through=${idOf(3)}`,
    );
    expect(numbers(jump.items)).toEqual([10, 9, 8, 7, 6, 5, 4, 3]);
    // The thread goes on from there.
    const older = await history(carolAgent, chat.id, `?cursor=${jump.nextCursor}`);
    expect(numbers(older.items)).toEqual([2, 1]);
    expect(older.nextCursor).toBeNull();

    // Without a cursor: from the newest. A message already on a loaded page moves nothing.
    expect(numbers((await history(carolAgent, chat.id, `?through=${idOf(28)}`)).items)).toEqual([
      30, 29, 28,
    ]);
    const loaded = await history(
      carolAgent,
      chat.id,
      `?cursor=${newest.nextCursor}&through=${idOf(25)}`,
    );
    expect(loaded).toEqual({ items: [], nextCursor: newest.nextCursor });

    await carolAgent.get(`/api/v1/conversations/${chat.id}/messages?through=${GHOST}`).expect(404);
    await aliceAgent
      .get(`/api/v1/conversations/${chat.id}/messages?through=${idOf(3)}`)
      .expect(404);

    // Past the limit of one answer the jump is refused, not cut short.
    await t.prisma.message.createMany({
      data: Array.from({ length: MESSAGES_THROUGH_MAX }, (_, index) => ({
        conversationId: chat.id,
        senderId: carol.id,
        content: `Later ${index}`,
        createdAt: new Date(Date.UTC(2026, 10, 2, 12, 0, index)),
      })),
    });
    const tooFar = await carolAgent
      .get(`/api/v1/conversations/${chat.id}/messages?through=${idOf(30)}`)
      .expect(400);
    expect(apiErrorSchema.parse(tooFar.body).message).toBe('That message is too far back');
  });
});
