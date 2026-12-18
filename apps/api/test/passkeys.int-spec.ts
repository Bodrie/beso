import { ConfigService } from '@nestjs/config';
import { accountExportSchema, apiErrorSchema, meResponseSchema } from '@beso/shared';
import {
  PASSKEY_MAX_PER_ACCOUNT,
  type PasskeyOptions,
  passkeyListSchema,
  passkeyOptionsSchema,
  passkeySchema,
} from '@beso/shared/passkeys';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { EmailTokensService } from '../src/auth/email-tokens.service.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import { type TestApp, createTestApp } from './setup/app.js';
import { SoftAuthenticator } from './setup/authenticator.js';
import {
  type CreatedUser,
  TEST_PASSWORD,
  type TestAgent,
  createUser,
  login,
} from './setup/factories.js';
import { waitForEmail } from './setup/outbox.js';

const codeOf = (body: unknown): string => apiErrorSchema.parse(body).code;
const messageOf = (body: unknown): string => apiErrorSchema.parse(body).message;

describe('passkeys (ADR 0027)', () => {
  let t: TestApp;
  let origin: string;
  let rpId: string;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let aliceAgent: TestAgent;
  let bobAgent: TestAgent;

  beforeAll(async () => {
    t = await createTestApp();
    const webUrl = new URL(t.app.get(ConfigService).get<string>('WEB_URL') ?? '');
    origin = webUrl.origin;
    rpId = webUrl.hostname;
    alice = await createUser(t.prisma, { username: 'alice' });
    bob = await createUser(t.prisma, { username: 'bob' });
    aliceAgent = request.agent(t.server);
    await login(aliceAgent, alice.email);
    bobAgent = request.agent(t.server);
    await login(bobAgent, bob.email);
  });

  beforeEach(async () => {
    await t.prisma.$transaction([
      t.prisma.passkey.deleteMany(),
      t.prisma.webauthnChallenge.deleteMany(),
      t.prisma.user.updateMany({ data: { suspendedAt: null } }),
    ]);
  });

  afterAll(async () => {
    await t.app.close();
  });

  /** A device of the member's: one credential, bound to the web app's address. */
  const device = (behaviour: { userVerified?: boolean; synced?: boolean; origin?: string } = {}) =>
    new SoftAuthenticator({ origin, rpId, ...behaviour });

  const registrationOptions = async (agent: TestAgent): Promise<PasskeyOptions> =>
    passkeyOptionsSchema.parse(
      (
        await agent
          .post('/api/v1/auth/passkeys/options')
          .send({ password: TEST_PASSWORD })
          .expect(200)
      ).body,
    );

  /**
   * A challenge put straight into the table, for tests that are not about asking for one: the
   * options route takes ten requests a minute from one address, and every agent here has the
   * same. `userId` is whose passkey is being added; null is a sign-in.
   */
  const challengeFor = async (userId: string | null): Promise<PasskeyOptions> => {
    const challenge = randomBytes(32).toString('base64url');
    await t.prisma.webauthnChallenge.create({
      data: { challenge, userId, expiresAt: new Date(Date.now() + 5 * 60_000) },
    });
    return { challenge };
  };

  /** Sends what the device made as a new passkey of that member's. */
  const send = (agent: TestAgent, response: Record<string, unknown>, name = 'Phone') =>
    agent.post('/api/v1/auth/passkeys').send({ name, response });

  /** Adds a passkey for the member, as the Settings card would after the password. */
  const add = async (
    agent: TestAgent,
    user: CreatedUser,
    authenticator: SoftAuthenticator,
    name = 'Phone',
  ) => {
    const options = await challengeFor(user.id);
    return passkeySchema.parse(
      (await send(agent, authenticator.register(options), name).expect(201)).body,
    );
  };

  const signInOptions = async (): Promise<PasskeyOptions> =>
    passkeyOptionsSchema.parse(
      (await request(t.server).post('/api/v1/auth/passkeys/sign-in/options').expect(200)).body,
    );

  /** Signs in with the device in a browser that has no session, and answers that request. */
  const signIn = async (authenticator: SoftAuthenticator, browser = request.agent(t.server)) => {
    const options = await challengeFor(null);
    return browser
      .post('/api/v1/auth/passkeys/sign-in')
      .send({ response: authenticator.signIn(options) });
  };

  it('adds a passkey after the password, names it, lists it and says so by mail', async () => {
    const wrong = await aliceAgent
      .post('/api/v1/auth/passkeys/options')
      .send({ password: 'Not-my-password-1' })
      .expect(400);
    expect(apiErrorSchema.parse(wrong.body).fields).toEqual({ password: 'Wrong password' });

    const options = await registrationOptions(aliceAgent);
    expect(options).toMatchObject({
      rp: { id: rpId, name: 'BeSo' },
      user: { name: 'alice' },
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const phone = device();
    const created = await aliceAgent
      .post('/api/v1/auth/passkeys')
      .send({ name: '  Phone  ', response: phone.register(options) })
      .expect(201);
    const passkey = passkeySchema.parse(created.body);
    expect(passkey).toMatchObject({ name: 'Phone', lastUsedAt: null, synced: false });
    // The key is nobody's to read back: the answer names the passkey, nothing more.
    expect(Object.keys(created.body).toSorted()).toEqual([
      'createdAt',
      'id',
      'lastUsedAt',
      'name',
      'synced',
    ]);

    const list = passkeyListSchema.parse(
      (await aliceAgent.get('/api/v1/auth/passkeys').expect(200)).body,
    );
    expect(list.items.map((item) => item.name)).toEqual(['Phone']);
    expect(
      passkeyListSchema.parse((await bobAgent.get('/api/v1/auth/passkeys').expect(200)).body).items,
    ).toEqual([]);
    const mail = await waitForEmail(alice.email, /A passkey was added/);
    expect(mail.text).toContain('The passkey "Phone" was just added to your BeSo account');

    // A passkey its provider syncs is shown as one; the next options leave out what is there.
    const synced = await add(aliceAgent, alice, device({ synced: true }), 'Password manager');
    expect(synced.synced).toBe(true);
    const next = await registrationOptions(aliceAgent);
    expect(next.excludeCredentials).toHaveLength(2);

    await request(t.server).get('/api/v1/auth/passkeys').expect(401);
    await request(t.server)
      .post('/api/v1/auth/passkeys/options')
      .send({ password: TEST_PASSWORD })
      .expect(401);
    await send(aliceAgent, device().register(await challengeFor(alice.id)), '').expect(400);
  });

  it('takes one answer per challenge, from the member it was made for, in time, at this address', async () => {
    const options = await registrationOptions(aliceAgent);
    const phone = device();
    const answer = phone.register(options);
    await send(aliceAgent, answer).expect(201);
    // The same answer again: the challenge is spent.
    const replay = await send(aliceAgent, answer, 'Again').expect(400);
    expect(messageOf(replay.body)).toBe('This passkey could not be verified. Start again.');

    // Alice's challenge answered in bob's session.
    const hers = await challengeFor(alice.id);
    await send(bobAgent, device().register(hers), 'Borrowed').expect(400);

    // Answered after its five minutes.
    const late = await challengeFor(alice.id);
    await t.prisma.webauthnChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    await send(aliceAgent, device().register(late), 'Late').expect(400);

    // Made on another site (a look-alike page relaying the ceremony).
    const phished = device({ origin: 'https://beso.example.net' });
    await send(aliceAgent, phished.register(await challengeFor(alice.id)), 'Phished').expect(400);
    // A device that did not check who holds it is not enough.
    const unverified = device({ userVerified: false });
    await send(aliceAgent, unverified.register(await challengeFor(alice.id)), 'Unverified').expect(
      400,
    );
    // A sign-in's challenge does not add a passkey.
    await send(aliceAgent, device().register(await challengeFor(null)), 'Wrong kind').expect(400);
    expect(await t.prisma.passkey.count()).toBe(1);

    // The same credential cannot be added twice, to anyone.
    const again = await send(bobAgent, phone.register(await challengeFor(bob.id)), 'Copy').expect(
      409,
    );
    expect(messageOf(again.body)).toBe('This passkey is already in use');
  });

  it('signs a member in with a passkey and nothing else', async () => {
    const phone = device();
    const passkey = await add(aliceAgent, alice, phone);

    const options = await signInOptions();
    // Nobody is named: the browser offers whatever passkeys it holds for this address.
    expect(options).toMatchObject({ rpId, userVerification: 'required' });
    expect(options.allowCredentials ?? []).toEqual([]);

    const browser = request.agent(t.server);
    const answer = phone.signIn(options);
    const signedIn = await browser
      .post('/api/v1/auth/passkeys/sign-in')
      .send({ response: answer })
      .expect(200);
    expect(meResponseSchema.parse(signedIn.body).user.username).toBe('alice');
    // It is a session like the password's: cookies that open the app.
    const me = meResponseSchema.parse((await browser.get('/api/v1/auth/me').expect(200)).body);
    expect(me.user.id).toBe(alice.id);

    const stored = await t.prisma.passkey.findUniqueOrThrow({ where: { id: passkey.id } });
    expect(stored.counter).toBe(1n);
    expect(stored.lastUsedAt).not.toBeNull();
    const list = passkeyListSchema.parse(
      (await aliceAgent.get('/api/v1/auth/passkeys').expect(200)).body,
    );
    expect(list.items[0]?.lastUsedAt).not.toBeNull();

    // The same signature again opens nothing: its challenge is spent.
    const replay = await request(t.server)
      .post('/api/v1/auth/passkeys/sign-in')
      .send({ response: answer })
      .expect(401);
    expect(messageOf(replay.body)).toBe('This passkey could not be used to sign in');
  });

  it('refuses every other signature with the same answer', async () => {
    const phone = device();
    await add(aliceAgent, alice, phone);
    const refused = 'This passkey could not be used to sign in';

    // A passkey this site never saw.
    const stranger = await signIn(device());
    expect(stranger.status).toBe(401);
    expect(messageOf(stranger.body)).toBe(refused);

    // The right key, signing for another site.
    const elsewhere = new SoftAuthenticator({ origin: 'https://beso.example.net', rpId });
    Object.assign(elsewhere, {
      credentialId: phone.credentialId,
      privateKey: Reflect.get(phone, 'privateKey'),
    });
    expect((await signIn(elsewhere)).status).toBe(401);

    // A challenge of our own making that we never handed out.
    const invented = await request(t.server)
      .post('/api/v1/auth/passkeys/sign-in')
      .send({ response: phone.signIn({ challenge: 'bm90LW91cnM' }) })
      .expect(401);
    expect(messageOf(invented.body)).toBe(refused);

    // A counter that went backwards: a copy of the key is in use somewhere.
    expect((await signIn(phone)).status).toBe(200);
    await t.prisma.passkey.updateMany({ data: { counter: 50n } });
    expect((await signIn(phone)).status).toBe(401);

    // A device that did not check its holder.
    await t.prisma.passkey.updateMany({ data: { counter: 0n } });
    Object.assign(Reflect.get(phone, 'behaviour') as object, { userVerified: false });
    expect((await signIn(phone)).status).toBe(401);

    // A body that is no credential at all is a validation error, not a crash.
    await request(t.server)
      .post('/api/v1/auth/passkeys/sign-in')
      .send({ response: {} })
      .expect(400);
  });

  it('keeps a suspended member out, passkey or not', async () => {
    const phone = device();
    await add(bobAgent, bob, phone);
    await t.prisma.user.update({ where: { id: bob.id }, data: { suspendedAt: new Date() } });

    const refused = await signIn(phone);
    expect(refused.status).toBe(403);
    expect(codeOf(refused.body)).toBe('SUSPENDED');
  });

  it('removes a passkey, which then opens nothing, and says so by mail', async () => {
    const phone = device();
    const passkey = await add(aliceAgent, alice, phone, 'Old phone');

    await bobAgent.delete(`/api/v1/auth/passkeys/${passkey.id}`).expect(404);
    await aliceAgent.delete(`/api/v1/auth/passkeys/${passkey.id}`).expect(204);
    await aliceAgent.delete(`/api/v1/auth/passkeys/${passkey.id}`).expect(404);

    expect((await signIn(phone)).status).toBe(401);
    const mail = await waitForEmail(alice.email, /A passkey was removed/);
    expect(mail.text).toContain('The passkey "Old phone" was just removed from your BeSo account');
  });

  it('removes every passkey when the password is reset by mail, and none when it is changed', async () => {
    const carol = await createUser(t.prisma);
    const carolAgent = request.agent(t.server);
    await login(carolAgent, carol.email);
    const phone = device();
    await add(carolAgent, carol, phone);

    // Changed from inside the session: the member is there and can look at the list.
    await carolAgent
      .post('/api/v1/auth/password')
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'Another-pass-2' })
      .expect(204);
    expect((await signIn(phone)).status).toBe(200);

    // Reset through the inbox: the way an owner takes an account back, so nothing else stays.
    const token = await t.app.get(EmailTokensService).issue(carol.id, 'password_reset');
    await request(t.server)
      .post('/api/v1/auth/reset-password')
      .send({ token, newPassword: 'Brand-new-9' })
      .expect(200);
    expect(await t.prisma.passkey.count({ where: { userId: carol.id } })).toBe(0);
    expect((await signIn(phone)).status).toBe(401);
  });

  it('stops at ten passkeys an account', async () => {
    await t.prisma.passkey.createMany({
      data: Array.from({ length: PASSKEY_MAX_PER_ACCOUNT }, (_, index) => ({
        userId: alice.id,
        credentialId: `seeded-${index}`,
        publicKey: Buffer.from([index]),
        name: `Key ${index}`,
      })),
    });
    const full = await aliceAgent
      .post('/api/v1/auth/passkeys/options')
      .send({ password: TEST_PASSWORD })
      .expect(400);
    expect(messageOf(full.body)).toMatch(/^An account can have 10 passkeys/);

    // A ceremony started below the limit and finished after it was reached is refused too: the
    // limit was checked at the start only (audit 2026-12-18).
    const late = await send(aliceAgent, device().register(await challengeFor(alice.id))).expect(
      400,
    );
    expect(messageOf(late.body)).toMatch(/^An account can have 10 passkeys/);
    expect(await t.prisma.passkey.count({ where: { userId: alice.id } })).toBe(
      PASSKEY_MAX_PER_ACCOUNT,
    );
  });

  it('lists the passkeys in the export, without their keys, and clears unanswered challenges', async () => {
    await add(aliceAgent, alice, device(), 'Laptop');
    const mine = accountExportSchema.parse(
      (await aliceAgent.get('/api/v1/users/me/export').expect(200)).body,
    );
    expect(mine.passkeys).toMatchObject([{ name: 'Laptop', lastUsedAt: null }]);

    // Two challenges nobody answers: one past its time, one still good.
    await signInOptions();
    await signInOptions();
    const [stale] = await t.prisma.webauthnChallenge.findMany({ take: 1 });
    await t.prisma.webauthnChallenge.update({
      where: { challenge: stale?.challenge ?? '' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await t.app.get(JobsService).runDaily(new Date());
    expect(await t.prisma.webauthnChallenge.count()).toBe(1);
  });
});
