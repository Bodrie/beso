import { apiErrorSchema, conversationSchema, messageSchema, userPublicSchema } from '@beso/shared';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import { type CreatedUser, type TestAgent, createUser, login } from './setup/factories.js';

/** Who may write to whom, and what is shown of a read (R23). */
describe('chat privacy', () => {
  let t: TestApp;

  const agentFor = async (user: CreatedUser): Promise<TestAgent> => {
    const agent = request.agent(t.server);
    await login(agent, user.email);
    return agent;
  };
  const conversation = async (agent: TestAgent, id: string) =>
    conversationSchema.parse((await agent.get(`/api/v1/conversations/${id}`).expect(200)).body);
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
  });

  afterAll(async () => {
    await t.app.close();
  });

  const setting = (agent: TestAgent, patch: Record<string, unknown>) =>
    agent.patch('/api/v1/users/me/settings').send(patch).expect(200);
  const profile = async (agent: TestAgent, userId: string) =>
    userPublicSchema.parse((await agent.get(`/api/v1/users/${userId}`).expect(200)).body);
  const refusal = async (response: { body: unknown }) => apiErrorSchema.parse(response.body);

  it('lets a member choose who may start a chat with them or add them to one', async () => {
    const [zoe, yan, xia, wes] = await Promise.all([
      createUser(t.prisma, { name: 'Zoe Zahn' }),
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    const [zoeAgent, yanAgent, xiaAgent, wesAgent] = await Promise.all([
      agentFor(zoe),
      agentFor(yan),
      agentFor(xia),
      agentFor(wes),
    ]);
    // Wes opens a thread with zoe while she takes anyone's messages, and says nothing yet.
    const early = conversationSchema.parse(
      (await wesAgent.put(`/api/v1/conversations/direct/${zoe.id}`).expect(200)).body,
    );
    expect((await profile(yanAgent, zoe.id)).canMessage).toBe(true);

    // Zoe follows xia and takes messages from the people she follows.
    await zoeAgent.put(`/api/v1/users/${xia.id}/follow`).expect(200);
    await setting(zoeAgent, { messagesFrom: 'following' });
    expect((await profile(yanAgent, zoe.id)).canMessage).toBe(false);
    expect((await profile(xiaAgent, zoe.id)).canMessage).toBe(true);

    const closed = await refusal(
      await yanAgent.put(`/api/v1/conversations/direct/${zoe.id}`).expect(403),
    );
    expect(closed).toMatchObject({
      code: 'FORBIDDEN',
      message: 'This member has limited who can message them',
    });
    const fromXia = conversationSchema.parse(
      (await xiaAgent.put(`/api/v1/conversations/direct/${zoe.id}`).expect(200)).body,
    );
    await send(xiaAgent, fromXia.id, 'Hello Zoe');
    // The thread wes opened earlier is still empty: its first words are a new chat too.
    await wesAgent
      .post(`/api/v1/conversations/${early.id}/messages`)
      .send({ content: 'Hi?' })
      .expect(403);

    // Groups follow the same rule, at creation and when people are added.
    const refusedGroup = await refusal(
      await yanAgent
        .post('/api/v1/conversations')
        .send({ title: 'Plans', memberIds: [zoe.id, xia.id] })
        .expect(400),
    );
    expect(refusedGroup.fields?.memberIds).toBe('Zoe Zahn has limited who can add them to chats');
    const yansGroup = await createGroup(yanAgent, 'Plans', [xia.id]);
    const refusedAdd = await refusal(
      await yanAgent
        .post(`/api/v1/conversations/${yansGroup.id}/members`)
        .send({ userIds: [zoe.id] })
        .expect(400),
    );
    expect(refusedAdd.fields?.userIds).toBe('Zoe Zahn has limited who can add them to chats');
    const xiasGroup = await createGroup(xiaAgent, 'Friends', [zoe.id]);
    expect(memberIds(xiasGroup)).toEqual([xia.id, zoe.id].toSorted());

    // Nobody: no new chat from anyone, the one under way goes on, and zoe herself may write
    // first, after which the other side answers freely.
    await setting(zoeAgent, { messagesFrom: 'nobody' });
    expect((await profile(xiaAgent, zoe.id)).canMessage).toBe(false);
    await send(xiaAgent, fromXia.id, 'Still here');
    await xiaAgent
      .post('/api/v1/conversations')
      .send({ title: 'Another', memberIds: [zoe.id] })
      .expect(400);
    // Naming someone who is already in the group adds nobody and asks nothing of them.
    await xiaAgent
      .post(`/api/v1/conversations/${xiasGroup.id}/members`)
      .send({ userIds: [zoe.id] })
      .expect(200);
    const zoeToYan = conversationSchema.parse(
      (await zoeAgent.put(`/api/v1/conversations/direct/${yan.id}`).expect(200)).body,
    );
    await send(zoeAgent, zoeToYan.id, 'I write first');
    await send(yanAgent, zoeToYan.id, 'And I may answer');
  });

  it('never pulls someone into a group across a block', async () => {
    const [uma, tom, sam] = await Promise.all([
      createUser(t.prisma, { name: 'Uma Ulm' }),
      createUser(t.prisma, { name: 'Tom Tull' }),
      createUser(t.prisma),
    ]);
    const [umaAgent, tomAgent] = await Promise.all([agentFor(uma), agentFor(tom)]);
    await umaAgent.put(`/api/v1/users/${tom.id}/block`).expect(204);

    // The blocked member cannot add the blocker, and the blocker cannot add them.
    const byBlocked = await refusal(
      await tomAgent
        .post('/api/v1/conversations')
        .send({ title: 'Reunion', memberIds: [uma.id, sam.id] })
        .expect(400),
    );
    expect(byBlocked.fields?.memberIds).toBe('Uma Ulm has limited who can add them to chats');
    const tomsGroup = await createGroup(tomAgent, 'Reunion', [sam.id]);
    await tomAgent
      .post(`/api/v1/conversations/${tomsGroup.id}/members`)
      .send({ userIds: [uma.id] })
      .expect(400);
    await umaAgent
      .post('/api/v1/conversations')
      .send({ title: 'Mine', memberIds: [tom.id] })
      .expect(400);
    expect((await conversation(tomAgent, tomsGroup.id)).members).toHaveLength(2);
  });

  it('nor next to someone they are blocked with, whoever does the adding', async () => {
    // Audit 2026-12-18: a third member, on good terms with both, could bring them together.
    const [uma, tom, sam, wes] = await Promise.all([
      createUser(t.prisma, { name: 'Uma Ulm' }),
      createUser(t.prisma, { name: 'Tom Tull' }),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    const [umaAgent, samAgent] = await Promise.all([agentFor(uma), agentFor(sam)]);
    await umaAgent.put(`/api/v1/users/${tom.id}/block`).expect(204);

    const samsGroup = await createGroup(samAgent, 'Friends', [uma.id]);
    const adding = await refusal(
      await samAgent
        .post(`/api/v1/conversations/${samsGroup.id}/members`)
        .send({ userIds: [tom.id] })
        .expect(400),
    );
    expect(adding.fields?.userIds).toBe('Tom Tull has limited who can add them to chats');
    const both = await refusal(
      await samAgent
        .post('/api/v1/conversations')
        .send({ title: 'Everyone', memberIds: [uma.id, tom.id] })
        .expect(400),
    );
    expect(both.fields?.memberIds).toMatch(/have limited who can add them to chats$/);
    // Someone blocked with nobody there joins as ever.
    await samAgent
      .post(`/api/v1/conversations/${samsGroup.id}/members`)
      .send({ userIds: [wes.id] })
      .expect(200);
    expect(memberIds(await conversation(samAgent, samsGroup.id))).toEqual(
      [sam.id, uma.id, wes.id].toSorted(),
    );
  });

  it('shows a read mark only between members who both show "Seen"', async () => {
    const [ann, ben, cat] = await Promise.all([
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    const [annAgent, benAgent, catAgent] = await Promise.all([
      agentFor(ann),
      agentFor(ben),
      agentFor(cat),
    ]);
    const group = await createGroup(annAgent, 'Readers', [ben.id, cat.id]);
    await send(annAgent, group.id, 'Read this');
    await benAgent.post(`/api/v1/conversations/${group.id}/read`).expect(200);
    await catAgent.post(`/api/v1/conversations/${group.id}/read`).expect(200);
    const marks = async (agent: TestAgent) =>
      Object.fromEntries(
        (await conversation(agent, group.id)).members.map((member) => [
          member.user.id,
          member.lastReadAt !== null,
        ]),
      );
    expect(await marks(annAgent)).toEqual({ [ann.id]: true, [ben.id]: true, [cat.id]: true });

    // Ben hides his: nobody reads it, and he reads nobody's but his own.
    await setting(benAgent, { showSeen: false });
    expect(await marks(annAgent)).toEqual({ [ann.id]: true, [ben.id]: false, [cat.id]: true });
    expect(await marks(catAgent)).toEqual({ [ann.id]: true, [ben.id]: false, [cat.id]: true });
    expect(await marks(benAgent)).toEqual({ [ann.id]: false, [ben.id]: true, [cat.id]: false });
    // His unread count still works from his own mark.
    await send(annAgent, group.id, 'And this');
    expect((await conversation(benAgent, group.id)).unreadCount).toBe(1);

    await setting(benAgent, { showSeen: true });
    expect(await marks(annAgent)).toEqual({ [ann.id]: true, [ben.id]: true, [cat.id]: true });
  });
});
