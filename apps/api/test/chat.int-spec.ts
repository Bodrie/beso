import { randomUUID } from 'node:crypto';
import {
  MESSAGE_MAX_IMAGES,
  SOCKET_EVENTS,
  apiErrorSchema,
  conversationListSchema,
  conversationReadPayloadSchema,
  conversationSchema,
  markReadAckSchema,
  markReadResultSchema,
  messageAckSchema,
  messageListSchema,
  messageSchema,
  presenceUpdateSchema,
  revisionListSchema,
  sessionListSchema,
  typingUpdateSchema,
  uploadResponseSchema,
  voiceUploadResponseSchema,
} from '@beso/shared';
import { JwtService } from '@nestjs/jwt';
import sharp from 'sharp';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { MAX_SOCKETS_PER_USER } from '../src/chat/chat.gateway.js';
import { AccessTokensService } from '../src/tokens/access-tokens.service.js';
import { type TestApp, createTestApp } from './setup/app.js';
import { TEST_PASSWORD, type CreatedUser, type TestAgent, createUser } from './setup/factories.js';
import {
  collectUntil,
  connect,
  connectError,
  connected,
  disconnected,
  sessionFor,
  signInOf,
  until,
  waitFor,
} from './setup/sockets.js';
import { fakeOpusFile } from './setup/ogg.js';

function png(): Promise<Buffer> {
  return sharp({ create: { width: 320, height: 200, channels: 3, background: '#3366aa' } })
    .png()
    .toBuffer();
}

async function uploadPicture(agent: TestAgent, kind: string) {
  const response = await agent
    .post(`/api/v1/uploads?kind=${kind}`)
    .attach('file', await png(), 'pic.png')
    .expect(201);
  return uploadResponseSchema.parse(response.body);
}

/** The direct conversation between the agent's user and `userId` (idempotent). */
async function directWith(agent: TestAgent, userId: string) {
  const response = await agent.put(`/api/v1/conversations/direct/${userId}`).expect(200);
  return conversationSchema.parse(response.body);
}

async function listFor(agent: TestAgent) {
  return conversationListSchema.parse((await agent.get('/api/v1/conversations').expect(200)).body);
}

const presenceIds = (payload: unknown): string[] =>
  presenceUpdateSchema
    .parse(payload)
    .map((u) => u.id)
    .toSorted();

describe('chat', () => {
  let t: TestApp;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let carol: CreatedUser;
  let aliceSession: { agent: TestAgent; token: string };
  let bobSession: { agent: TestAgent; token: string };
  let carolSession: { agent: TestAgent; token: string };
  const sockets: Socket[] = [];

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
    alice = await createUser(t.prisma);
    bob = await createUser(t.prisma);
    carol = await createUser(t.prisma);
    aliceSession = await sessionFor(t, alice);
    bobSession = await sessionFor(t, bob);
    carolSession = await sessionFor(t, carol);
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    await t.app.close();
  });

  describe('handshake', () => {
    it('refuses sockets without a valid session', async () => {
      const anonymous = connect(t, {});
      const forged = connect(t, { token: 'not-a-token' });
      sockets.push(anonymous, forged);

      expect((await connectError(anonymous)).message).toBe('Unauthorized');
      expect((await connectError(forged)).message).toBe('Unauthorized');
    });

    it('refuses handshakes from foreign origins even with a valid session', async () => {
      const foreign = connect(t, { token: aliceSession.token, origin: 'https://evil.example' });
      const ours = connect(t, { token: aliceSession.token, origin: 'http://localhost:5173' });
      sockets.push(foreign, ours);
      await expect(connectError(foreign)).resolves.toBeInstanceOf(Error);
      await connected(ours);
    });

    it('refuses expired tokens, tokens without a subject and tokens of no session', async () => {
      const jwt = t.app.get(JwtService);
      const sid = signInOf(aliceSession.token);
      const expired = connect(t, {
        token: await jwt.signAsync({ sub: alice.id, sid }, { expiresIn: -10 }),
      });
      const noSubject = connect(t, { token: await jwt.signAsync({ role: 'admin', sid }) });
      // Signed with our key, but for a sign-in nobody made (ADR 0031).
      const noSession = connect(t, {
        token: await jwt.signAsync({ sub: alice.id, sid: randomUUID() }),
      });
      sockets.push(expired, noSubject, noSession);

      expect((await connectError(expired)).message).toBe('Unauthorized');
      expect((await connectError(noSubject)).message).toBe('Unauthorized');
      expect((await connectError(noSession)).message).toBe('Unauthorized');
    });

    it('refuses the token of a member who no longer exists', async () => {
      const ghost = await createUser(t.prisma);
      const { token } = await sessionFor(t, ghost);
      // The sessions go with the account, and the token with its session.
      await t.prisma.user.delete({ where: { id: ghost.id } });
      const socket = connect(t, { token });
      sockets.push(socket);

      expect((await connectError(socket)).message).toBe('Unauthorized');
    });

    it('caps the number of sockets per user', async () => {
      const opened = Array.from({ length: MAX_SOCKETS_PER_USER }, () =>
        connect(t, { token: carolSession.token }),
      );
      const extra = connect(t, { token: carolSession.token });
      sockets.push(...opened, extra);
      await Promise.all(opened.map(connected));

      expect((await connectError(extra)).message).toBe('Too many connections');
    });

    it('gives the slot back for a connection that closed while it was being checked', async () => {
      // Audit 2026-12-18: socket.io drops such a socket without a "disconnect", so the slot the
      // handshake took for it was never given back, and five of them locked the member out.
      const dana = await createUser(t.prisma);
      const { token } = await sessionFor(t, dana);
      const tokens = t.app.get(AccessTokensService);
      const verify = tokens.verify.bind(tokens);
      let checking = () => {};
      const reached = new Promise<void>((resolve) => {
        checking = resolve;
      });
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const held = vi.spyOn(tokens, 'verify').mockImplementationOnce(async (raw) => {
        checking();
        await released;
        return verify(raw);
      });
      try {
        const leaving = connect(t, { token });
        sockets.push(leaving);
        leaving.connect();
        await reached;
        leaving.disconnect();
        // Long enough for the server to see the transport close, then the check answers.
        await new Promise((resolve) => setTimeout(resolve, 200));
        release();
        await new Promise((resolve) => setTimeout(resolve, 100));
      } finally {
        held.mockRestore();
      }

      const opened = Array.from({ length: MAX_SOCKETS_PER_USER }, () => connect(t, { token }));
      sockets.push(...opened);
      await Promise.all(opened.map(connected));
    });

    it('closes a socket when its access token expires', async () => {
      const jwt = t.app.get(JwtService);
      const shortLived = connect(t, {
        token: await jwt.signAsync(
          { sub: alice.id, sid: signInOf(aliceSession.token) },
          { expiresIn: 1 },
        ),
      });
      sockets.push(shortLived);

      const gone = disconnected(shortLived);
      await connected(shortLived);
      expect(await gone).toBe('io server disconnect');
    });
  });

  it('tracks presence per user, from the cookie or an auth token', async () => {
    const aliceSocket = connect(t, { cookie: `access_token=${aliceSession.token}` });
    const aliceTab2 = connect(t, { token: aliceSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(aliceSocket, aliceTab2, bobSocket);

    const first = waitFor<unknown>(aliceSocket, SOCKET_EVENTS.presenceUpdate);
    await connected(aliceSocket);
    expect(presenceIds(await first)).toEqual([alice.id]);

    // A second tab gets the current list itself; nobody else is told.
    const tabList = waitFor<unknown>(aliceTab2, SOCKET_EVENTS.presenceUpdate);
    await connected(aliceTab2);
    expect(presenceIds(await tabList)).toEqual([alice.id]);

    const withBob = waitFor<unknown>(
      aliceSocket,
      SOCKET_EVENTS.presenceUpdate,
      (p) => presenceIds(p).length === 2,
    );
    const bobInitial = waitFor<unknown>(bobSocket, SOCKET_EVENTS.presenceUpdate);
    await connected(bobSocket);
    expect(presenceIds(await withBob)).toEqual([alice.id, bob.id].toSorted());
    expect(presenceIds(await bobInitial)).toEqual([alice.id, bob.id].toSorted());

    // Closing one of Alice's tabs must not report her offline: Bob sees nothing until Alice fully leaves.
    const afterAliceLeft = waitFor<unknown>(bobSocket, SOCKET_EVENTS.presenceUpdate);
    aliceTab2.disconnect();
    aliceSocket.disconnect();
    expect(presenceIds(await afterAliceLeft)).toEqual([bob.id]);
  });

  it('delivers persisted messages to every member only, with history, the list and read receipts', async () => {
    const aliceSocket = connect(t, { token: aliceSession.token });
    const aliceTab2 = connect(t, { token: aliceSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    const carolSocket = connect(t, { token: carolSession.token });
    sockets.push(aliceSocket, aliceTab2, bobSocket, carolSocket);
    await Promise.all([
      connected(aliceSocket),
      connected(aliceTab2),
      connected(bobSocket),
      connected(carolSocket),
    ]);

    const direct = await directWith(aliceSession.agent, bob.id);
    expect(direct).toMatchObject({
      kind: 'direct',
      title: null,
      lastMessage: null,
      unreadCount: 0,
    });
    expect(direct.members.map((m) => m.user.id).toSorted()).toEqual([alice.id, bob.id].toSorted());
    // Nothing said yet: the thread is not listed.
    expect((await listFor(bobSession.agent)).items).toEqual([]);

    const bobReceives = waitFor<unknown>(bobSocket, SOCKET_EVENTS.messageNew);
    const aliceTabReceives = waitFor<unknown>(aliceTab2, SOCKET_EVENTS.messageNew);
    const carolSaw = collectUntil<unknown>(
      carolSocket,
      SOCKET_EVENTS.messageNew,
      Promise.all([bobReceives, aliceTabReceives]),
    );
    const ack = messageAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: direct.id,
        content: '  hello bob  ',
      }),
    );
    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    expect(ack.message).toMatchObject({
      conversationId: direct.id,
      senderId: alice.id,
      content: 'hello bob',
    });
    expect(messageSchema.parse(await bobReceives).id).toBe(ack.message.id);
    expect(messageSchema.parse(await aliceTabReceives).id).toBe(ack.message.id);
    expect(await carolSaw).toEqual([]);

    // HTTP sending reaches open sockets the same way.
    const bobReceivesHttp = waitFor<unknown>(bobSocket, SOCKET_EVENTS.messageNew);
    const viaHttp = messageSchema.parse(
      (
        await aliceSession.agent
          .post(`/api/v1/conversations/${direct.id}/messages`)
          .send({ content: 'and via http' })
          .expect(201)
      ).body,
    );
    expect(messageSchema.parse(await bobReceivesHttp).id).toBe(viaHttp.id);

    const history = messageListSchema.parse(
      (await bobSession.agent.get(`/api/v1/conversations/${direct.id}/messages`).expect(200)).body,
    );
    expect(history.items.map((m) => m.content)).toEqual(['and via http', 'hello bob']);

    const bobList = await listFor(bobSession.agent);
    expect(bobList.items).toHaveLength(1);
    expect(bobList.items[0]).toMatchObject({
      id: direct.id,
      lastMessage: { id: viaHttp.id },
      unreadCount: 2,
    });
    // Writing counts as reading: the sender has nothing unread and a read call changes nothing.
    expect((await listFor(aliceSession.agent)).items[0]?.unreadCount).toBe(0);
    const aliceRead = markReadResultSchema.parse(
      (await aliceSession.agent.post(`/api/v1/conversations/${direct.id}/read`).expect(200)).body,
    );
    expect(aliceRead.readAt).toBe(viaHttp.createdAt);

    const aliceNotified = waitFor<unknown>(aliceSocket, SOCKET_EVENTS.conversationRead);
    const carolSawRead = collectUntil<unknown>(
      carolSocket,
      SOCKET_EVENTS.conversationRead,
      aliceNotified,
    );
    const readAck = markReadAckSchema.parse(
      await bobSocket.emitWithAck(SOCKET_EVENTS.messageRead, { conversationId: direct.id }),
    );
    expect(readAck.ok).toBe(true);
    expect(conversationReadPayloadSchema.parse(await aliceNotified)).toMatchObject({
      conversationId: direct.id,
      userId: bob.id,
    });
    expect(await carolSawRead).toEqual([]);

    const bobAsSeenByAlice = (await listFor(aliceSession.agent)).items[0]?.members.find(
      (member) => member.user.id === bob.id,
    );
    expect(bobAsSeenByAlice?.lastReadAt).not.toBeNull();
    expect(bobAsSeenByAlice?.lastReadAt ?? '').toBe(readAck.ok ? readAck.readAt : '');
    expect((await listFor(bobSession.agent)).items[0]?.unreadCount).toBe(0);
  });

  it('validates socket payloads and reports errors in the ack', async () => {
    const aliceSocket = connect(t, { token: aliceSession.token });
    const carolSocket = connect(t, { token: carolSession.token });
    sockets.push(aliceSocket, carolSocket);
    await Promise.all([connected(aliceSocket), connected(carolSocket)]);
    const direct = await directWith(aliceSession.agent, bob.id);

    const empty = messageAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: direct.id,
        content: '  ',
      }),
    );
    expect(empty).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR', fields: { content: expect.any(String) } },
    });

    const ghost = messageAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: '00000000-0000-7000-8000-000000000000',
        content: 'hi',
      }),
    );
    expect(ghost).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    // Not a member: the conversation does not exist as far as Carol is concerned.
    const outsider = messageAckSchema.parse(
      await carolSocket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: direct.id,
        content: 'let me in',
      }),
    );
    expect(outsider).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const outsiderRead = markReadAckSchema.parse(
      await carolSocket.emitWithAck(SOCKET_EVENTS.messageRead, { conversationId: direct.id }),
    );
    expect(outsiderRead).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    const badRead = markReadAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageRead, { conversationId: 'nope' }),
    );
    expect(badRead).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR', fields: { conversationId: expect.any(String) } },
    });
  });

  it('sends pictures: an owned upload of kind "message", text optional', async () => {
    const aliceSocket = connect(t, { token: aliceSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(aliceSocket, bobSocket);
    await Promise.all([connected(aliceSocket), connected(bobSocket)]);
    const direct = await directWith(aliceSession.agent, bob.id);

    const picture = await uploadPicture(aliceSession.agent, 'message');
    expect(picture.key).toMatch(/^message\//);
    expect(picture.width).toBe(320);

    const bobReceives = waitFor<unknown>(bobSocket, SOCKET_EVENTS.messageNew);
    const ack = messageAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: direct.id,
        imageKey: picture.key,
      }),
    );
    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    // The single `imageKey` is how a tab opened before `imageKeys` sends one: it still works,
    // and such a tab still reads `image` and `imageUrl`, the first of the pictures.
    const image = { url: picture.url, width: picture.width, height: picture.height };
    expect(ack.message).toMatchObject({
      content: '',
      images: [image],
      image,
      imageUrl: picture.url,
    });
    expect(messageSchema.parse(await bobReceives).images).toEqual([image]);

    // Text and picture together over HTTP; the picture shows up in history and the list.
    const both = await uploadPicture(aliceSession.agent, 'message');
    const viaHttp = messageSchema.parse(
      (
        await aliceSession.agent
          .post(`/api/v1/conversations/${direct.id}/messages`)
          .send({ content: ' look ', imageKeys: [both.key] })
          .expect(201)
      ).body,
    );
    expect(viaHttp).toMatchObject({
      content: 'look',
      images: [{ url: both.url }],
      imageUrl: both.url,
    });
    const history = messageListSchema.parse(
      (await bobSession.agent.get(`/api/v1/conversations/${direct.id}/messages`).expect(200)).body,
    );
    expect(history.items[0]).toMatchObject({ id: viaHttp.id, images: [{ url: both.url }] });
    expect((await listFor(bobSession.agent)).items[0]?.lastMessage).toMatchObject({
      id: viaHttp.id,
      images: [{ url: both.url }],
    });

    // Neither text nor picture.
    const nothing = messageAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageSend, { conversationId: direct.id }),
    );
    expect(nothing).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR', fields: { content: expect.any(String) } },
    });

    // Uploads of another kind, and other people's uploads, are refused on the key.
    const postPicture = await uploadPicture(aliceSession.agent, 'post');
    const wrongKind = await aliceSession.agent
      .post(`/api/v1/conversations/${direct.id}/messages`)
      .send({ imageKey: postPicture.key })
      .expect(400);
    expect(apiErrorSchema.parse(wrongKind.body).fields).toHaveProperty('imageKey');
    const bobsPicture = await uploadPicture(bobSession.agent, 'message');
    const notMine = await aliceSession.agent
      .post(`/api/v1/conversations/${direct.id}/messages`)
      .send({ imageKey: bobsPicture.key })
      .expect(400);
    expect(apiErrorSchema.parse(notMine.body).fields).toEqual({ imageKey: 'Unknown upload' });
  });

  it('sends several pictures as one message, in the order given, and takes them back together', async () => {
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(bobSocket);
    await connected(bobSocket);
    const direct = await directWith(aliceSession.agent, bob.id);
    const send = (body: object) =>
      aliceSession.agent.post(`/api/v1/conversations/${direct.id}/messages`).send(body);
    const one = await uploadPicture(aliceSession.agent, 'message');
    const two = await uploadPicture(aliceSession.agent, 'message');
    const three = await uploadPicture(aliceSession.agent, 'message');
    const sizeOf = (upload: typeof one) => ({
      url: upload.url,
      width: upload.width,
      height: upload.height,
    });

    // Not in the order they were uploaded: the order of the keys is the order shown.
    const pushed = waitFor<unknown>(bobSocket, SOCKET_EVENTS.messageNew);
    const sent = messageSchema.parse(
      (await send({ content: 'three', imageKeys: [three.key, one.key, two.key] }).expect(201)).body,
    );
    expect(sent.images).toEqual([sizeOf(three), sizeOf(one), sizeOf(two)]);
    // A tab opened before this shows the first.
    expect(sent).toMatchObject({ image: sizeOf(three), imageUrl: three.url });
    expect(messageSchema.parse(await pushed)).toEqual(sent);
    const history = messageListSchema.parse(
      (await bobSession.agent.get(`/api/v1/conversations/${direct.id}/messages`).expect(200)).body,
    );
    expect(history.items[0]).toEqual(sent);
    expect((await listFor(bobSession.agent)).items[0]?.lastMessage).toEqual(sent);

    // Without text they are still a message; an answer quotes it as a picture.
    const bare = await uploadPicture(aliceSession.agent, 'message');
    const noText = messageSchema.parse((await send({ imageKeys: [bare.key] }).expect(201)).body);
    expect(noText).toMatchObject({ content: '', images: [sizeOf(bare)] });
    const answer = messageSchema.parse(
      (
        await bobSession.agent
          .post(`/api/v1/conversations/${direct.id}/messages`)
          .send({ content: 'nice', replyToId: sent.id })
          .expect(201)
      ).body,
    );
    expect(answer.replyTo).toMatchObject({ id: sent.id, excerpt: 'three', attachment: 'picture' });

    // The same picture twice, more than a message takes, and somebody else's are refused.
    const twice = await send({ imageKeys: [bare.key, bare.key] }).expect(400);
    expect(apiErrorSchema.parse(twice.body).fields).toHaveProperty('imageKeys');
    const tooMany = await send({
      imageKeys: Array.from(
        { length: MESSAGE_MAX_IMAGES + 1 },
        (_, index) => `message/0199b6a0-0000-7000-8000-${String(index).padStart(12, '0')}.webp`,
      ),
    }).expect(400);
    expect(apiErrorSchema.parse(tooMany.body).fields).toEqual({
      imageKeys: `A message can have at most ${MESSAGE_MAX_IMAGES} pictures`,
    });
    const bobs = await uploadPicture(bobSession.agent, 'message');
    const notMine = await send({ imageKeys: [one.key, bobs.key] }).expect(400);
    expect(apiErrorSchema.parse(notMine.body).fields).toEqual({ imageKeys: 'Unknown upload' });
    // An empty list is no picture at all.
    await send({ imageKeys: [] }).expect(400);

    // Deleting the message takes every picture with it: the rows and the files.
    const deleted = messageSchema.parse(
      (
        await aliceSession.agent
          .delete(`/api/v1/conversations/${direct.id}/messages/${sent.id}`)
          .expect(200)
      ).body,
    );
    expect(deleted).toMatchObject({ content: '', images: [], image: null, imageUrl: null });
    expect(await t.prisma.messageImage.count({ where: { messageId: sent.id } })).toBe(0);
    for (const upload of [one, two, three]) {
      // oxlint-disable-next-line no-await-in-loop -- three requests, one after another
      await request(t.server).get(`/api/v1/uploads/${upload.key}`).expect(404);
    }
    expect(
      await t.prisma.upload.count({ where: { key: { in: [one.key, two.key, three.key] } } }),
    ).toBe(0);
    // The other message's picture is untouched, and its quote of the deleted one says so.
    await request(t.server).get(`/api/v1/uploads/${bare.key}`).expect(200);
    const after = messageListSchema.parse(
      (await bobSession.agent.get(`/api/v1/conversations/${direct.id}/messages`).expect(200)).body,
    );
    expect(after.items.find((item) => item.id === answer.id)?.replyTo).toMatchObject({
      attachment: null,
      deleted: true,
    });
  });

  it('sends voice messages: Opus the browser encoded, alone, at most 30 seconds', async () => {
    const aliceSocket = connect(t, { token: aliceSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(aliceSocket, bobSocket);
    await Promise.all([connected(aliceSocket), connected(bobSocket)]);
    const direct = await directWith(aliceSession.agent, bob.id);
    const uploadVoice = (agent: TestAgent, file: Buffer) =>
      agent.post('/api/v1/uploads/voice').attach('file', file, 'voice.ogg');

    // The length comes from the file, and the file comes back as audio.
    const clip = voiceUploadResponseSchema.parse(
      (await uploadVoice(aliceSession.agent, fakeOpusFile(3000)).expect(201)).body,
    );
    expect(clip.key).toMatch(/^voice\/.*\.ogg$/);
    expect(clip.durationMs).toBe(3000);
    const served = await request(t.server).get(`/api/v1/uploads/${clip.key}`).expect(200);
    expect(served.headers['content-type']).toMatch(/^audio\/ogg/);
    await request(t.server)
      .get(`/api/v1/uploads/${clip.key.replace('.ogg', '.webp')}`)
      .expect(404);

    // Too long, or not Ogg Opus at all.
    const tooLong = await uploadVoice(aliceSession.agent, fakeOpusFile(30_001)).expect(400);
    expect(apiErrorSchema.parse(tooLong.body).fields).toHaveProperty('file');
    await uploadVoice(aliceSession.agent, await png()).expect(415);

    // Sent over the socket with its waveform; everyone gets the clip as the message.
    const peaks = [0.1, 0.6, 1, 0.4];
    const bobReceives = waitFor<unknown>(bobSocket, SOCKET_EVENTS.messageNew);
    const ack = messageAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: direct.id,
        voiceKey: clip.key,
        voicePeaks: peaks,
      }),
    );
    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    const voice = { url: clip.url, durationMs: 3000, peaks };
    expect(ack.message).toMatchObject({ content: '', image: null, voice });
    expect(messageSchema.parse(await bobReceives).voice).toEqual(voice);
    expect((await listFor(bobSession.agent)).items[0]?.lastMessage?.voice).toEqual(voice);

    // Alone: no text or picture with it; only an own upload of the voice kind.
    const withText = messageAckSchema.parse(
      await aliceSocket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: direct.id,
        voiceKey: clip.key,
        content: 'and this',
      }),
    );
    expect(withText).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR', fields: { voiceKey: expect.any(String) } },
    });
    const picture = await uploadPicture(aliceSession.agent, 'message');
    const wrongKind = await aliceSession.agent
      .post(`/api/v1/conversations/${direct.id}/messages`)
      .send({ voiceKey: picture.key })
      .expect(400);
    expect(apiErrorSchema.parse(wrongKind.body).fields).toHaveProperty('voiceKey');
    const bobsClip = voiceUploadResponseSchema.parse(
      (await uploadVoice(bobSession.agent, fakeOpusFile(1000)).expect(201)).body,
    );
    const notMine = await aliceSession.agent
      .post(`/api/v1/conversations/${direct.id}/messages`)
      .send({ voiceKey: bobsClip.key })
      .expect(400);
    expect(apiErrorSchema.parse(notMine.body).fields).toEqual({ voiceKey: 'Unknown upload' });

    // No text to edit; deleting takes the file with it.
    await aliceSession.agent
      .patch(`/api/v1/conversations/${direct.id}/messages/${ack.message.id}`)
      .send({ content: 'words' })
      .expect(400);
    const deleted = messageSchema.parse(
      (
        await aliceSession.agent
          .delete(`/api/v1/conversations/${direct.id}/messages/${ack.message.id}`)
          .expect(200)
      ).body,
    );
    expect(deleted.voice).toBeNull();
    await request(t.server).get(`/api/v1/uploads/${clip.key}`).expect(404);
  });

  it('relays typing to the other members only and drops bad or foreign signals', async () => {
    const aliceSocket = connect(t, { token: aliceSession.token });
    const aliceTab2 = connect(t, { token: aliceSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    const carolSocket = connect(t, { token: carolSession.token });
    sockets.push(aliceSocket, aliceTab2, bobSocket, carolSocket);
    await Promise.all([
      connected(aliceSocket),
      connected(aliceTab2),
      connected(bobSocket),
      connected(carolSocket),
    ]);
    const direct = await directWith(aliceSession.agent, bob.id);

    const bobStopped = waitFor<unknown>(
      bobSocket,
      SOCKET_EVENTS.typingUpdate,
      (payload) => !typingUpdateSchema.parse(payload).typing,
    );
    const bobSaw = collectUntil<unknown>(bobSocket, SOCKET_EVENTS.typingUpdate, bobStopped);
    const carolSaw = collectUntil<unknown>(carolSocket, SOCKET_EVENTS.typingUpdate, bobStopped);
    const aliceSaw = collectUntil<unknown>(aliceTab2, SOCKET_EVENTS.typingUpdate, bobStopped);

    aliceSocket.emit(SOCKET_EVENTS.typing, { conversationId: direct.id, typing: true });
    aliceSocket.emit(SOCKET_EVENTS.typing, { conversationId: 'nope', typing: true });
    // Carol is not in this conversation: nothing is relayed for her.
    carolSocket.emit(SOCKET_EVENTS.typing, { conversationId: direct.id, typing: true });
    aliceSocket.emit(SOCKET_EVENTS.typing, { conversationId: direct.id, typing: false });

    expect(await bobSaw).toEqual([
      { conversationId: direct.id, userId: alice.id, typing: true },
      { conversationId: direct.id, userId: alice.id, typing: false },
    ]);
    expect(await carolSaw).toEqual([]);
    expect(await aliceSaw).toEqual([]);
  });

  it('rate limits socket sends per user', async () => {
    const spammer = await createUser(t.prisma);
    const { agent, token } = await sessionFor(t, spammer);
    const socket = connect(t, { token });
    sockets.push(socket);
    await connected(socket);
    const direct = await directWith(agent, bob.id);

    const results = [];
    for (let i = 0; i < 61; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose: the window counts calls
      const ack = await socket.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: direct.id,
        content: `m${i}`,
      });
      results.push(messageAckSchema.parse(ack));
    }
    expect(results.slice(0, 60).every((r) => r.ok)).toBe(true);
    expect(results[60]).toMatchObject({ ok: false, error: { code: 'TOO_MANY_REQUESTS' } });
  });

  it('rate limits typing signals per user by dropping them', async () => {
    const chatterbox = await createUser(t.prisma);
    const { agent, token } = await sessionFor(t, chatterbox);
    const socket = connect(t, { token });
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(socket, bobSocket);
    await Promise.all([connected(socket), connected(bobSocket)]);
    const direct = await directWith(agent, bob.id);

    const received: unknown[] = [];
    bobSocket.on(SOCKET_EVENTS.typingUpdate, (payload: unknown) => received.push(payload));
    for (let i = 0; i < 125; i += 1) {
      socket.emit(SOCKET_EVENTS.typing, { conversationId: direct.id, typing: true });
    }
    // The limiter decides on receipt; the relays drain one after another, then nothing more comes.
    await until(() => received.length >= 120);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received).toHaveLength(120);
  });

  it('cuts every open socket when all sessions are revoked', async () => {
    const victim = await createUser(t.prisma);
    const session = await sessionFor(t, victim);
    const socket = connect(t, { token: session.token });
    sockets.push(socket);
    await connected(socket);

    const gone = disconnected(socket);
    await session.agent.post('/api/v1/auth/logout-all').expect(204);
    expect(await gone).toBe('io server disconnect');
  });

  it('cuts the sockets of a device signed out from another one, at once, and leaves the other on (ADR 0031)', async () => {
    const member = await createUser(t.prisma);
    const laptop = await sessionFor(t, member);
    const phone = await sessionFor(t, member);
    const laptopSocket = connect(t, { token: laptop.token });
    const laptopTab = connect(t, { token: laptop.token });
    const phoneSocket = connect(t, { token: phone.token });
    sockets.push(laptopSocket, laptopTab, phoneSocket);
    await Promise.all([laptopSocket, laptopTab, phoneSocket].map(connected));

    // "Sign out" on the laptop's row of the phone's sessions list.
    const list = sessionListSchema.parse(
      (await phone.agent.get('/api/v1/auth/sessions').expect(200)).body,
    );
    const laptopRow = list.items.find((session) => !session.current);
    const gone = Promise.all([disconnected(laptopSocket), disconnected(laptopTab)]);
    await phone.agent.delete(`/api/v1/auth/sessions/${laptopRow?.id}`).expect(204);
    expect(await gone).toEqual(['io server disconnect', 'io server disconnect']);

    // The laptop's token would have run for minutes more: it opens nothing now, by socket or by
    // HTTP, and there is no new one to be had.
    const again = connect(t, { token: laptop.token });
    sockets.push(again);
    expect((await connectError(again)).message).toBe('Unauthorized');
    await laptop.agent.get('/api/v1/auth/me').expect(401);
    await laptop.agent.post('/api/v1/auth/refresh').expect(401);

    // The phone did the signing out and notices nothing.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(phoneSocket.connected).toBe(true);
    await phone.agent.get('/api/v1/auth/me').expect(200);
  });

  it('cuts the other devices when the password changes, and when one signs itself out its own tabs', async () => {
    const member = await createUser(t.prisma);
    const here = await sessionFor(t, member);
    const elsewhere = await sessionFor(t, member);
    const mine = connect(t, { token: here.token });
    const theirs = connect(t, { token: elsewhere.token });
    sockets.push(mine, theirs);
    await Promise.all([mine, theirs].map(connected));

    const cut = disconnected(theirs);
    await here.agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'An0ther-Password!' })
      .expect(204);
    expect(await cut).toBe('io server disconnect');
    await elsewhere.agent.get('/api/v1/auth/me').expect(401);
    expect(mine.connected).toBe(true);
    await here.agent.get('/api/v1/auth/me').expect(200);

    // Signing out ends that browser's session: a tab left open elsewhere in it is cut too.
    const own = disconnected(mine);
    await here.agent.post('/api/v1/auth/logout').expect(204);
    expect(await own).toBe('io server disconnect');
  });

  it("pushes a note to oneself once to each of the writer's tabs and to nobody else", async () => {
    const tab = connect(t, { token: carolSession.token });
    const otherTab = connect(t, { token: carolSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(tab, otherTab, bobSocket);
    await Promise.all([connected(tab), connected(otherTab), connected(bobSocket)]);

    const notes = await directWith(carolSession.agent, carol.id);
    expect(notes.members.map((m) => m.user.id)).toEqual([carol.id]);

    const here: unknown[] = [];
    const there: unknown[] = [];
    const elsewhere: unknown[] = [];
    tab.on(SOCKET_EVENTS.messageNew, (payload) => here.push(payload));
    otherTab.on(SOCKET_EVENTS.messageNew, (payload) => there.push(payload));
    bobSocket.on(SOCKET_EVENTS.messageNew, (payload) => elsewhere.push(payload));
    const ack = messageAckSchema.parse(
      await tab.emitWithAck(SOCKET_EVENTS.messageSend, {
        conversationId: notes.id,
        content: 'water the plants',
      }),
    );
    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    expect(ack.message).toMatchObject({ senderId: carol.id, content: 'water the plants' });
    await until(() => here.length > 0 && there.length > 0);
    // A second copy would have been emitted with the first; give it time to arrive anyway.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(here.map((payload) => messageSchema.parse(payload).id)).toEqual([ack.message.id]);
    expect(there.map((payload) => messageSchema.parse(payload).id)).toEqual([ack.message.id]);
    expect(elsewhere).toEqual([]);

    // One row, the writer's, and nothing to read.
    const thread = messageListSchema.parse(
      (await carolSession.agent.get(`/api/v1/conversations/${notes.id}/messages`).expect(200)).body,
    );
    expect(thread.items.map((message) => message.id)).toEqual([ack.message.id]);
    const listed = (await listFor(carolSession.agent)).items.find((c) => c.id === notes.id);
    expect(listed).toMatchObject({ unreadCount: 0, lastMessage: { id: ack.message.id } });
  });

  it('requires a session on the HTTP endpoints', async () => {
    await request(t.server).get('/api/v1/conversations').expect(401);
    await request(t.server).put(`/api/v1/conversations/direct/${bob.id}`).expect(401);
    await request(t.server)
      .post(`/api/v1/conversations/${bob.id}/messages`)
      .send({ content: 'x' })
      .expect(401);
  });
});

describe('group lifecycle pushes', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('tells every member about a new group, a newcomer and a leaver, and the leaver about the end', async () => {
    const [alice, bob, carol] = await Promise.all([
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const carolSession = await sessionFor(t, carol);
    const bobSocket = connect(t, { cookie: `access_token=${bobSession.token}` });
    const carolSocket = connect(t, { cookie: `access_token=${carolSession.token}` });
    await Promise.all([connected(bobSocket), connected(carolSocket)]);

    // Creation reaches bob (a member) but not carol (not yet).
    const bobTold = waitFor<{ conversationId: string }>(bobSocket, 'conversation:update');
    const carolHeard = collectUntil<unknown>(carolSocket, 'conversation:update', bobTold);
    const created = await aliceSession.agent
      .post('/api/v1/conversations')
      .send({ title: 'Lifecycle', memberIds: [bob.id] })
      .expect(201);
    const groupId = (created.body as { id: string }).id;
    expect((await bobTold).conversationId).toBe(groupId);
    expect(await carolHeard).toEqual([]);

    // Adding carol: she and bob both hear "update".
    const bobAgain = waitFor<{ conversationId: string }>(bobSocket, 'conversation:update');
    const carolNow = waitFor<{ conversationId: string }>(carolSocket, 'conversation:update');
    await aliceSession.agent
      .post(`/api/v1/conversations/${groupId}/members`)
      .send({ userIds: [carol.id] })
      .expect(200);
    expect((await bobAgain).conversationId).toBe(groupId);
    expect((await carolNow).conversationId).toBe(groupId);

    // Bob leaves: bob gets "removed", carol gets "update".
    const bobRemoved = waitFor<{ conversationId: string }>(bobSocket, 'conversation:removed');
    const carolUpdated = waitFor<{ conversationId: string }>(carolSocket, 'conversation:update');
    await bobSession.agent.delete(`/api/v1/conversations/${groupId}/members/me`).expect(204);
    expect((await bobRemoved).conversationId).toBe(groupId);
    expect((await carolUpdated).conversationId).toBe(groupId);

    bobSocket.close();
    carolSocket.close();
  });
});

describe('read marks reach the reader too', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
  });

  afterAll(async () => {
    await t.app.close();
  });

  it("pushes conversation:read to the reader's other tabs as well as to the others (review L9)", async () => {
    const [alice, bob] = await Promise.all([createUser(t.prisma), createUser(t.prisma)]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const otherTab = connect(t, { cookie: `access_token=${aliceSession.token}` });
    const bobSocket = connect(t, { cookie: `access_token=${bobSession.token}` });
    await Promise.all([connected(otherTab), connected(bobSocket)]);

    const direct = (
      await aliceSession.agent.put(`/api/v1/conversations/direct/${bob.id}`).expect(200)
    ).body as { id: string };
    await bobSession.agent
      .post(`/api/v1/conversations/${direct.id}/messages`)
      .send({ content: 'hi' })
      .expect(201);

    const tabHears = waitFor<{ conversationId: string; userId: string }>(
      otherTab,
      'conversation:read',
    );
    const bobHears = waitFor<{ conversationId: string; userId: string }>(
      bobSocket,
      'conversation:read',
    );
    await aliceSession.agent.post(`/api/v1/conversations/${direct.id}/read`).expect(200);
    expect(await tabHears).toMatchObject({ conversationId: direct.id, userId: alice.id });
    expect(await bobHears).toMatchObject({ conversationId: direct.id, userId: alice.id });

    otherTab.close();
    bobSocket.close();
  });
});

describe('chat follow-ups (B3b): pagination, deletion, roles and system lines', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
  });

  afterAll(async () => {
    await t.app.close();
  });

  const createGroup = async (agent: TestAgent, title: string, memberIds: string[]) =>
    conversationSchema.parse(
      (await agent.post('/api/v1/conversations').send({ title, memberIds }).expect(201)).body,
    );
  const say = (agent: TestAgent, conversationId: string, content: string) =>
    agent.post(`/api/v1/conversations/${conversationId}/messages`).send({ content }).expect(201);
  const roleOf = (
    conversation: { members: { user: { id: string }; role: string }[] },
    id: string,
  ) => conversation.members.find((member) => member.user.id === id)?.role;

  it('pages the list by activity: the newest message or, for a quiet group, its creation', async () => {
    const alice = await createUser(t.prisma);
    const others = await Promise.all([
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    const { agent } = await sessionFor(t, alice);
    const groups: string[] = [];
    for (const [index, other] of others.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- creation order is the point
      groups.push((await createGroup(agent, `Group ${index}`, [other.id])).id);
    }
    // A message in the first group makes it the most recent.
    await say(agent, groups[0] ?? '', 'bump');

    const first = conversationListSchema.parse(
      (await agent.get('/api/v1/conversations?limit=2').expect(200)).body,
    );
    expect(first.items.map((row) => row.id)).toEqual([groups[0], groups[2]]);
    expect(first.nextCursor).not.toBeNull();
    const second = conversationListSchema.parse(
      (await agent.get(`/api/v1/conversations?limit=2&cursor=${first.nextCursor}`).expect(200))
        .body,
    );
    expect(second.items.map((row) => row.id)).toEqual([groups[1]]);
    expect(second.nextCursor).toBeNull();
    await agent.get('/api/v1/conversations?cursor=not-a-cursor').expect(400);
  });

  it('lets the sender take a message back for everyone, and nobody else', async () => {
    const [alice, bob] = await Promise.all([createUser(t.prisma), createUser(t.prisma)]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const bobSocket = connect(t, { cookie: `access_token=${bobSession.token}` });
    await connected(bobSocket);

    const direct = conversationSchema.parse(
      (await aliceSession.agent.put(`/api/v1/conversations/direct/${bob.id}`).expect(200)).body,
    );
    const message = messageSchema.parse((await say(aliceSession.agent, direct.id, 'secret')).body);
    expect(message).toMatchObject({ kind: 'user', deletedAt: null, system: null });
    expect((await listFor(bobSession.agent)).items[0]?.unreadCount).toBe(1);

    await bobSession.agent
      .delete(`/api/v1/conversations/${direct.id}/messages/${message.id}`)
      .expect(403);
    const pushed = waitFor<unknown>(bobSocket, 'message:deleted');
    const deleted = messageSchema.parse(
      (
        await aliceSession.agent
          .delete(`/api/v1/conversations/${direct.id}/messages/${message.id}`)
          .expect(200)
      ).body,
    );
    expect(deleted).toMatchObject({ id: message.id, content: '', images: [], imageUrl: null });
    expect(deleted.deletedAt).not.toBeNull();
    expect(messageSchema.parse(await pushed)).toEqual(deleted);

    // Nothing left to read; the row stays in the history and as the list snippet.
    const bobList = await listFor(bobSession.agent);
    expect(bobList.items[0]?.unreadCount).toBe(0);
    expect(bobList.items[0]?.lastMessage).toEqual(deleted);
    const history = messageListSchema.parse(
      (await bobSession.agent.get(`/api/v1/conversations/${direct.id}/messages`).expect(200)).body,
    );
    expect(history.items.map((row) => row.id)).toEqual([message.id]);
    // Deleting twice is fine, and unknown ids are 404s.
    await aliceSession.agent
      .delete(`/api/v1/conversations/${direct.id}/messages/${message.id}`)
      .expect(200);
    await aliceSession.agent
      .delete(`/api/v1/conversations/${direct.id}/messages/${direct.id}`)
      .expect(404);
    bobSocket.close();
  });

  it('makes the creator admin; admins rename, promote, demote (never the last) and remove, with system lines', async () => {
    const [alice, bob, carol] = await Promise.all([
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const carolSession = await sessionFor(t, carol);
    const bobSocket = connect(t, { cookie: `access_token=${bobSession.token}` });
    const carolSocket = connect(t, { cookie: `access_token=${carolSession.token}` });
    await Promise.all([connected(bobSocket), connected(carolSocket)]);

    const group = await createGroup(aliceSession.agent, 'Roles', [bob.id, carol.id]);
    expect(roleOf(group, alice.id)).toBe('admin');
    expect(roleOf(group, bob.id)).toBe('member');

    // Rename: members may not, the admin may; everyone gets the fresh row and a system line.
    await bobSession.agent
      .patch(`/api/v1/conversations/${group.id}`)
      .send({ title: 'Nope' })
      .expect(403);
    const bobUpdated = waitFor<unknown>(bobSocket, 'conversation:update');
    const bobLine = waitFor<unknown>(bobSocket, 'message:new');
    const renamed = conversationSchema.parse(
      (
        await aliceSession.agent
          .patch(`/api/v1/conversations/${group.id}`)
          .send({ title: 'Renamed' })
          .expect(200)
      ).body,
    );
    expect(renamed.title).toBe('Renamed');
    expect(await bobUpdated).toEqual({ conversationId: group.id });
    const line = messageSchema.parse(await bobLine);
    expect(line).toMatchObject({
      kind: 'system',
      senderId: alice.id,
      system: { type: 'renamed', title: 'Renamed', actor: { id: alice.id } },
    });
    expect(renamed.lastMessage?.id).toBe(line.id);
    // A system line is nobody's unread.
    expect((await listFor(bobSession.agent)).items[0]?.unreadCount).toBe(0);

    // Roles: only admins change them; the last admin cannot be demoted.
    await bobSession.agent
      .put(`/api/v1/conversations/${group.id}/members/${carol.id}/role`)
      .send({ role: 'admin' })
      .expect(403);
    const demoteLast = await aliceSession.agent
      .put(`/api/v1/conversations/${group.id}/members/${alice.id}/role`)
      .send({ role: 'member' })
      .expect(400);
    expect(demoteLast.body).toMatchObject({ fields: { role: expect.any(String) } });
    const promoted = conversationSchema.parse(
      (
        await aliceSession.agent
          .put(`/api/v1/conversations/${group.id}/members/${bob.id}/role`)
          .send({ role: 'admin' })
          .expect(200)
      ).body,
    );
    expect(roleOf(promoted, bob.id)).toBe('admin');
    const demoted = conversationSchema.parse(
      (
        await bobSession.agent
          .put(`/api/v1/conversations/${group.id}/members/${alice.id}/role`)
          .send({ role: 'member' })
          .expect(200)
      ).body,
    );
    expect(roleOf(demoted, alice.id)).toBe('member');

    // Removal: members may not; the removed hears "removed", the rest a system line.
    await aliceSession.agent
      .delete(`/api/v1/conversations/${group.id}/members/${carol.id}`)
      .expect(403);
    await bobSession.agent
      .delete(`/api/v1/conversations/${group.id}/members/${bob.id}`)
      .expect(400);
    const carolRemoved = waitFor<unknown>(carolSocket, 'conversation:removed');
    await bobSession.agent
      .delete(`/api/v1/conversations/${group.id}/members/${carol.id}`)
      .expect(204);
    expect(await carolRemoved).toEqual({ conversationId: group.id });
    await carolSession.agent.get(`/api/v1/conversations/${group.id}`).expect(404);
    const history = messageListSchema.parse(
      (await aliceSession.agent.get(`/api/v1/conversations/${group.id}/messages`).expect(200)).body,
    );
    expect(history.items[0]).toMatchObject({
      kind: 'system',
      system: { type: 'member_removed', actor: { id: bob.id }, users: [{ id: carol.id }] },
    });
    // System lines cannot be deleted.
    await bobSession.agent
      .delete(`/api/v1/conversations/${group.id}/messages/${history.items[0]?.id}`)
      .expect(400);

    // The last admin leaving hands the role to the longest-standing member.
    await bobSession.agent.delete(`/api/v1/conversations/${group.id}/members/me`).expect(204);
    const after = conversationSchema.parse(
      (await aliceSession.agent.get(`/api/v1/conversations/${group.id}`).expect(200)).body,
    );
    expect(after.members.map((member) => [member.user.id, member.role])).toEqual([
      [alice.id, 'admin'],
    ]);
    expect(after.lastMessage).toMatchObject({
      kind: 'system',
      system: { type: 'member_left', actor: { id: bob.id } },
    });

    // Adding people writes a line too, and the newcomer gets it with the conversation.
    const carolBack = waitFor<unknown>(carolSocket, 'message:new');
    await aliceSession.agent
      .post(`/api/v1/conversations/${group.id}/members`)
      .send({ userIds: [carol.id] })
      .expect(200);
    expect(messageSchema.parse(await carolBack)).toMatchObject({
      kind: 'system',
      system: { type: 'members_added', actor: { id: alice.id }, users: [{ id: carol.id }] },
    });
    bobSocket.close();
    carolSocket.close();
  });
});

describe('chat extras (C5): editing, reactions and the new system lines', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
  });

  afterAll(async () => {
    await t.app.close();
  });

  const say = (agent: TestAgent, conversationId: string, content: string) =>
    agent.post(`/api/v1/conversations/${conversationId}/messages`).send({ content }).expect(201);
  const directBetween = async (agent: TestAgent, userId: string) =>
    conversationSchema.parse(
      (await agent.put(`/api/v1/conversations/direct/${userId}`).expect(200)).body,
    );

  it('lets the sender edit the text, keeps the history and pushes the new copy to everyone', async () => {
    const [alice, bob] = await Promise.all([createUser(t.prisma), createUser(t.prisma)]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const bobSocket = connect(t, { cookie: `access_token=${bobSession.token}` });
    await connected(bobSocket);
    const direct = await directBetween(aliceSession.agent, bob.id);
    const message = messageSchema.parse(
      (await say(aliceSession.agent, direct.id, 'teh text')).body,
    );
    expect(message).toMatchObject({ editedAt: null, reactions: [] });
    const path = `/api/v1/conversations/${direct.id}/messages/${message.id}`;

    await bobSession.agent.patch(path).send({ content: 'nope' }).expect(403);
    await aliceSession.agent.patch(path).send({ content: '  ' }).expect(400);
    // An unchanged text changes nothing.
    const same = messageSchema.parse(
      (await aliceSession.agent.patch(path).send({ content: 'teh text' }).expect(200)).body,
    );
    expect(same.editedAt).toBeNull();

    const pushed = waitFor<unknown>(bobSocket, 'message:updated');
    const edited = messageSchema.parse(
      (await aliceSession.agent.patch(path).send({ content: 'the text' }).expect(200)).body,
    );
    expect(edited).toMatchObject({ id: message.id, content: 'the text' });
    expect(edited.editedAt).not.toBeNull();
    expect(messageSchema.parse(await pushed)).toEqual(edited);
    const revisions = revisionListSchema.parse(
      (await bobSession.agent.get(`${path}/revisions`).expect(200)).body,
    );
    expect(revisions.items.map((revision) => revision.content)).toEqual(['teh text']);
    // The list snippet follows; the edit itself is nothing new to read.
    const bobList = await listFor(bobSession.agent);
    expect(bobList.items[0]?.lastMessage).toEqual(edited);
    expect(bobList.items[0]?.unreadCount).toBe(1);

    // A deleted message cannot be edited any more.
    await aliceSession.agent.delete(path).expect(200);
    await aliceSession.agent.patch(path).send({ content: 'again' }).expect(400);
    bobSocket.close();
  });

  it('takes one reaction per member, switches and removes it, with a push and nobody’s unread', async () => {
    const [alice, bob, carol] = await Promise.all([
      createUser(t.prisma),
      createUser(t.prisma),
      createUser(t.prisma),
    ]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const carolSession = await sessionFor(t, carol);
    const aliceSocket = connect(t, { cookie: `access_token=${aliceSession.token}` });
    await connected(aliceSocket);
    const direct = await directBetween(aliceSession.agent, bob.id);
    const message = messageSchema.parse(
      (await say(aliceSession.agent, direct.id, 'react to me')).body,
    );
    const path = `/api/v1/conversations/${direct.id}/messages/${message.id}/reaction`;

    const pushed = waitFor<unknown>(aliceSocket, 'message:updated');
    const loved = messageSchema.parse(
      (await bobSession.agent.put(path).send({ type: 'LOVE' }).expect(200)).body,
    );
    expect(loved.reactions).toEqual([{ userId: bob.id, type: 'LOVE' }]);
    expect(messageSchema.parse(await pushed)).toEqual(loved);
    // Switching keeps one entry per member; a second member adds theirs.
    const liked = messageSchema.parse(
      (await bobSession.agent.put(path).send({ type: 'LIKE' }).expect(200)).body,
    );
    expect(liked.reactions).toEqual([{ userId: bob.id, type: 'LIKE' }]);
    const both = messageSchema.parse(
      (await aliceSession.agent.put(path).send({ type: 'WOW' }).expect(200)).body,
    );
    expect(both.reactions).toEqual([
      { userId: bob.id, type: 'LIKE' },
      { userId: alice.id, type: 'WOW' },
    ]);
    const removed = messageSchema.parse((await bobSession.agent.delete(path).expect(200)).body);
    expect(removed.reactions).toEqual([{ userId: alice.id, type: 'WOW' }]);
    await bobSession.agent.delete(path).expect(200);

    // Reactions read nothing and are nobody's unread; outsiders and bad targets are refused.
    expect((await listFor(bobSession.agent)).items[0]?.unreadCount).toBe(1);
    await bobSession.agent.put(path).send({ type: 'HUG' }).expect(400);
    await carolSession.agent.put(path).send({ type: 'LIKE' }).expect(404);
    await aliceSession.agent
      .delete(`/api/v1/conversations/${direct.id}/messages/${message.id}`)
      .expect(200);
    await bobSession.agent.put(path).send({ type: 'LIKE' }).expect(400);
    aliceSocket.close();
  });

  it('writes a line when a group is created and when an admin role changes', async () => {
    const [alice, bob] = await Promise.all([createUser(t.prisma), createUser(t.prisma)]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const bobSocket = connect(t, { cookie: `access_token=${bobSession.token}` });
    await connected(bobSocket);

    const group = conversationSchema.parse(
      (
        await aliceSession.agent
          .post('/api/v1/conversations')
          .send({ title: 'Lines', memberIds: [bob.id] })
          .expect(201)
      ).body,
    );
    expect(group.lastMessage).toMatchObject({
      kind: 'system',
      senderId: alice.id,
      system: { type: 'group_created', actor: { id: alice.id }, users: [], title: 'Lines' },
    });
    // The line cannot be reacted to.
    await bobSession.agent
      .put(`/api/v1/conversations/${group.id}/messages/${group.lastMessage?.id}/reaction`)
      .send({ type: 'LIKE' })
      .expect(400);

    const promoted = waitFor<unknown>(bobSocket, 'message:new');
    await aliceSession.agent
      .put(`/api/v1/conversations/${group.id}/members/${bob.id}/role`)
      .send({ role: 'admin' })
      .expect(200);
    expect(messageSchema.parse(await promoted)).toMatchObject({
      kind: 'system',
      system: { type: 'admin_added', actor: { id: alice.id }, users: [{ id: bob.id }] },
    });
    await bobSession.agent
      .put(`/api/v1/conversations/${group.id}/members/${alice.id}/role`)
      .send({ role: 'member' })
      .expect(200);
    const history = messageListSchema.parse(
      (await aliceSession.agent.get(`/api/v1/conversations/${group.id}/messages`).expect(200)).body,
    );
    expect(history.items.map((row) => row.system?.type)).toEqual([
      'admin_removed',
      'admin_added',
      'group_created',
    ]);
    expect((await listFor(bobSession.agent)).items[0]?.unreadCount).toBe(0);
    bobSocket.close();
  });

  it('lets admins set and remove a group picture, with system lines, and drops the replaced files', async () => {
    const [alice, bob] = await Promise.all([createUser(t.prisma), createUser(t.prisma)]);
    const aliceSession = await sessionFor(t, alice);
    const bobSession = await sessionFor(t, bob);
    const bobSocket = connect(t, { cookie: `access_token=${bobSession.token}` });
    await connected(bobSocket);
    const group = conversationSchema.parse(
      (
        await aliceSession.agent
          .post('/api/v1/conversations')
          .send({ title: 'Pictured', memberIds: [bob.id] })
          .expect(201)
      ).body,
    );
    expect(group.pictureUrl).toBeNull();
    const direct = await directWith(aliceSession.agent, bob.id);
    expect(direct.pictureUrl).toBeNull();

    // Only an upload of kind `group`, only one's own, only by an admin, only on a group.
    const avatar = await uploadPicture(aliceSession.agent, 'avatar');
    const wrongKind = await aliceSession.agent
      .put(`/api/v1/conversations/${group.id}/picture`)
      .send({ pictureKey: avatar.key })
      .expect(400);
    expect(apiErrorSchema.parse(wrongKind.body).fields).toHaveProperty('pictureKey');
    const bobs = await uploadPicture(bobSession.agent, 'group');
    await bobSession.agent
      .put(`/api/v1/conversations/${group.id}/picture`)
      .send({ pictureKey: bobs.key })
      .expect(403);
    const notMine = await aliceSession.agent
      .put(`/api/v1/conversations/${group.id}/picture`)
      .send({ pictureKey: bobs.key })
      .expect(400);
    expect(apiErrorSchema.parse(notMine.body).fields).toEqual({ pictureKey: 'Unknown upload' });
    const first = await uploadPicture(aliceSession.agent, 'group');
    await aliceSession.agent
      .put(`/api/v1/conversations/${direct.id}/picture`)
      .send({ pictureKey: first.key })
      .expect(400);

    // The picture is framed like an avatar; setting it pushes the row and a line to everyone.
    expect([first.width, first.height]).toEqual([512, 512]);
    const bobUpdated = waitFor<unknown>(bobSocket, 'conversation:update');
    const bobLine = waitFor<unknown>(bobSocket, 'message:new');
    const pictured = conversationSchema.parse(
      (
        await aliceSession.agent
          .put(`/api/v1/conversations/${group.id}/picture`)
          .send({ pictureKey: first.key })
          .expect(200)
      ).body,
    );
    expect(pictured.pictureUrl).toBe(first.url);
    expect(await bobUpdated).toEqual({ conversationId: group.id });
    const line = messageSchema.parse(await bobLine);
    expect(line).toMatchObject({
      kind: 'system',
      senderId: alice.id,
      system: { type: 'picture_changed', actor: { id: alice.id }, users: [], title: null },
    });
    expect(pictured.lastMessage?.id).toBe(line.id);
    expect((await listFor(bobSession.agent)).items[0]).toMatchObject({
      id: group.id,
      pictureUrl: first.url,
      unreadCount: 0,
    });

    // A new picture drops the old file; the same key again changes nothing.
    const second = await uploadPicture(aliceSession.agent, 'group');
    await aliceSession.agent
      .put(`/api/v1/conversations/${group.id}/picture`)
      .send({ pictureKey: second.key })
      .expect(200);
    await request(t.server).get(`/api/v1/uploads/${first.key}`).expect(404);
    await request(t.server).get(`/api/v1/uploads/${second.key}`).expect(200);
    const same = conversationSchema.parse(
      (
        await aliceSession.agent
          .put(`/api/v1/conversations/${group.id}/picture`)
          .send({ pictureKey: second.key })
          .expect(200)
      ).body,
    );
    const history = messageListSchema.parse(
      (await aliceSession.agent.get(`/api/v1/conversations/${group.id}/messages`).expect(200)).body,
    );
    expect(history.items.map((row) => row.system?.type)).toEqual([
      'picture_changed',
      'picture_changed',
      'group_created',
    ]);
    expect(same.lastMessage?.id).toBe(history.items[0]?.id);

    // Removing: members may not; the file goes; a group without a picture is a no-op.
    await bobSession.agent.delete(`/api/v1/conversations/${group.id}/picture`).expect(403);
    const removed = conversationSchema.parse(
      (await aliceSession.agent.delete(`/api/v1/conversations/${group.id}/picture`).expect(200))
        .body,
    );
    expect(removed.pictureUrl).toBeNull();
    expect(removed.lastMessage).toMatchObject({
      kind: 'system',
      system: { type: 'picture_removed', actor: { id: alice.id } },
    });
    await request(t.server).get(`/api/v1/uploads/${second.key}`).expect(404);
    const again = conversationSchema.parse(
      (await aliceSession.agent.delete(`/api/v1/conversations/${group.id}/picture`).expect(200))
        .body,
    );
    expect(again.lastMessage?.id).toBe(removed.lastMessage?.id);

    // The last member out takes the picture's file with the group.
    const third = await uploadPicture(aliceSession.agent, 'group');
    await aliceSession.agent
      .put(`/api/v1/conversations/${group.id}/picture`)
      .send({ pictureKey: third.key })
      .expect(200);
    await bobSession.agent.delete(`/api/v1/conversations/${group.id}/members/me`).expect(204);
    await aliceSession.agent.delete(`/api/v1/conversations/${group.id}/members/me`).expect(204);
    await request(t.server).get(`/api/v1/uploads/${third.key}`).expect(404);
    bobSocket.close();
  });
});

describe('chat privacy over the socket (R23)', () => {
  let t: TestApp;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let aliceSession: { agent: TestAgent; token: string };
  let bobSession: { agent: TestAgent; token: string };
  const sockets: Socket[] = [];

  beforeAll(async () => {
    t = await createTestApp({ listen: true });
    alice = await createUser(t.prisma);
    bob = await createUser(t.prisma);
    aliceSession = await sessionFor(t, alice);
    bobSession = await sessionFor(t, bob);
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('keeps a member who hides their online status out of every list, and gives them none (R23)', async () => {
    const showOnline = (value: boolean) =>
      aliceSession.agent.patch('/api/v1/users/me/settings').send({ showOnline: value }).expect(200);
    await showOnline(false);
    const aliceSocket = connect(t, { token: aliceSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(aliceSocket, bobSocket);
    try {
      const aliceList = waitFor<unknown>(aliceSocket, SOCKET_EVENTS.presenceUpdate);
      await connected(aliceSocket);
      expect(presenceIds(await aliceList)).toEqual([]);
      const bobList = waitFor<unknown>(bobSocket, SOCKET_EVENTS.presenceUpdate);
      await connected(bobSocket);
      expect(presenceIds(await bobList)).toEqual([bob.id]);

      // Hidden is not unreachable: a message still arrives on her socket.
      const direct = await directWith(bobSession.agent, alice.id);
      const arrived = waitFor<unknown>(aliceSocket, SOCKET_EVENTS.messageNew);
      await bobSession.agent
        .post(`/api/v1/conversations/${direct.id}/messages`)
        .send({ content: 'Are you there?' })
        .expect(201);
      expect(messageSchema.parse(await arrived).content).toBe('Are you there?');

      // The switch works on the open sockets, both ways, without a reconnect.
      const bobSeesBoth = waitFor<unknown>(
        bobSocket,
        SOCKET_EVENTS.presenceUpdate,
        (p) => presenceIds(p).length === 2,
      );
      const aliceSeesBoth = waitFor<unknown>(
        aliceSocket,
        SOCKET_EVENTS.presenceUpdate,
        (p) => presenceIds(p).length === 2,
      );
      await showOnline(true);
      expect(presenceIds(await bobSeesBoth)).toEqual([alice.id, bob.id].toSorted());
      await aliceSeesBoth;

      const bobAlone = waitFor<unknown>(
        bobSocket,
        SOCKET_EVENTS.presenceUpdate,
        (p) => presenceIds(p).length === 1,
      );
      const aliceEmptied = waitFor<unknown>(
        aliceSocket,
        SOCKET_EVENTS.presenceUpdate,
        (p) => presenceIds(p).length === 0,
      );
      await showOnline(false);
      expect(presenceIds(await bobAlone)).toEqual([bob.id]);
      await aliceEmptied;
    } finally {
      await showOnline(true);
    }
  });

  it('shows neither side of a block the other as online, whenever the block is set or lifted', async () => {
    const people = await Promise.all([1, 2, 3].map(() => createUser(t.prisma)));
    const [dora, eli, fay] = people as [CreatedUser, CreatedUser, CreatedUser];
    const [doraSession, eliSession, faySession] = await Promise.all(
      people.map((person) => sessionFor(t, person)),
    );
    if (!doraSession || !eliSession || !faySession) throw new Error('three sessions expected');
    await doraSession.agent.put(`/api/v1/users/${eli.id}/block`).expect(204);

    const [doraSocket, eliSocket, faySocket] = [doraSession, eliSession, faySession].map(
      (session) => connect(t, { token: session.token }),
    ) as [Socket, Socket, Socket];
    sockets.push(doraSocket, eliSocket, faySocket);
    // Every list each of the two ever gets, to show the other is in none of them.
    const seen = { dora: [] as string[], eli: [] as string[] };
    doraSocket.on(SOCKET_EVENTS.presenceUpdate, (p: unknown) => seen.dora.push(...presenceIds(p)));
    eliSocket.on(SOCKET_EVENTS.presenceUpdate, (p: unknown) => seen.eli.push(...presenceIds(p)));
    const shows = (socket: Socket, ...expected: CreatedUser[]) => {
      const ids = expected.map((person) => person.id).toSorted();
      return waitFor<unknown>(
        socket,
        SOCKET_EVENTS.presenceUpdate,
        (p) => presenceIds(p).join() === ids.join(),
      );
    };

    const settled = [
      shows(doraSocket, dora, fay),
      shows(eliSocket, eli, fay),
      shows(faySocket, dora, eli, fay),
    ];
    await Promise.all([connected(doraSocket), connected(eliSocket), connected(faySocket)]);
    await Promise.all(settled);
    // A second tab is answered alone, by the same rule.
    const doraTab = connect(t, { token: doraSession.token });
    sockets.push(doraTab);
    const tabList = shows(doraTab, dora, fay);
    await connected(doraTab);
    await tabList;
    expect(seen.dora).not.toContain(eli.id);
    expect(seen.eli).not.toContain(dora.id);

    // Lifted while both are online: each is in the other's list again, without a reconnect.
    const together = [shows(doraSocket, dora, eli, fay), shows(eliSocket, dora, eli, fay)];
    await doraSession.agent.delete(`/api/v1/users/${eli.id}/block`).expect(204);
    await Promise.all(together);

    // And set from the other side: gone from both lists, still in everybody else's.
    const apart = [
      shows(doraSocket, dora, fay),
      shows(eliSocket, eli, fay),
      shows(faySocket, dora, eli, fay),
    ];
    await eliSession.agent.put(`/api/v1/users/${dora.id}/block`).expect(204);
    await Promise.all(apart);
  });

  it('tells of a read only as far as "Seen" is shown between the two (R23)', async () => {
    const showSeen = (value: boolean) =>
      bobSession.agent.patch('/api/v1/users/me/settings').send({ showSeen: value }).expect(200);
    const aliceSocket = connect(t, { token: aliceSession.token });
    const bobSocket = connect(t, { token: bobSession.token });
    sockets.push(aliceSocket, bobSocket);
    await Promise.all([connected(aliceSocket), connected(bobSocket)]);
    const direct = await directWith(aliceSession.agent, bob.id);
    await showSeen(false);
    try {
      await aliceSession.agent
        .post(`/api/v1/conversations/${direct.id}/messages`)
        .send({ content: 'Did you read this?' })
        .expect(201);
      // Bob's own tabs hear of his read (their badge goes down); alice, to whom it is not shown,
      // hears nothing.
      const bobsOwn = waitFor<unknown>(bobSocket, SOCKET_EVENTS.conversationRead);
      const aliceHeard = collectUntil<unknown>(
        aliceSocket,
        SOCKET_EVENTS.conversationRead,
        bobsOwn.then(() => new Promise((resolve) => setTimeout(resolve, 150))),
      );
      const ack = markReadAckSchema.parse(
        await bobSocket.emitWithAck(SOCKET_EVENTS.messageRead, { conversationId: direct.id }),
      );
      expect(ack.ok).toBe(true);
      expect(conversationReadPayloadSchema.parse(await bobsOwn).userId).toBe(bob.id);
      expect(await aliceHeard).toEqual([]);
      const bobAsAliceReadsIt = (await listFor(aliceSession.agent)).items
        .find((row) => row.id === direct.id)
        ?.members.find((member) => member.user.id === bob.id);
      expect(bobAsAliceReadsIt?.lastReadAt).toBeNull();
    } finally {
      await showSeen(true);
    }
  });
});
