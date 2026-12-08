import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  NO_PASSWORD_YET,
  accountExportSchema,
  apiErrorSchema,
  authProvidersSchema,
  googleLinkSchema,
  inviteSchema,
  meResponseSchema,
} from '@beso/shared';
import request from 'supertest';
import { EmailTokensService } from '../src/auth/email-tokens.service.js';
import {
  GOOGLE_CLIENT,
  type GoogleClient,
  type GoogleProfile,
} from '../src/google/google.client.js';
import { GoogleService } from '../src/google/google.service.js';
import { type TestApp, createTestApp } from './setup/app.js';
import {
  type CreatedUser,
  TEST_PASSWORD,
  type TestAgent,
  createUser,
  login,
} from './setup/factories.js';
import { waitForEmail } from './setup/outbox.js';

/**
 * Google, as far as the API can tell: an authorization page that hands out a code, and a token
 * endpoint that says who a code belongs to, if the PKCE verifier matches the challenge the
 * round trip started with.
 */
class FakeGoogle implements GoogleClient {
  /** The code a sign-in at "Google" comes back with → who signed in there. */
  readonly people = new Map<string, GoogleProfile>();
  private readonly challenges = new Map<string, string>();
  lastRedirectUri = '';

  authorizationUrl(params: {
    state: string;
    challenge: string;
    nonce: string;
    redirectUri: string;
  }) {
    this.challenges.set(params.state, params.challenge);
    this.lastRedirectUri = params.redirectUri;
    return `https://accounts.google.test/auth?state=${params.state}`;
  }

  exchange({ code, verifier }: { code: string; verifier: string }): Promise<GoogleProfile> {
    const profile = this.people.get(code);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (!profile || ![...this.challenges.values()].includes(challenge)) {
      return Promise.reject(new Error('invalid_grant'));
    }
    return Promise.resolve(profile);
  }
}

const person = (name: string, overrides: Partial<GoogleProfile> = {}): GoogleProfile => ({
  subject: `google-${name}`,
  email: `${name}@gmail.test`,
  emailVerified: true,
  name: `${name[0]?.toUpperCase()}${name.slice(1)} Example`,
  ...overrides,
});

describe('sign in with Google (ADR 0028)', () => {
  let t: TestApp;
  let google: FakeGoogle;
  let webUrl: string;
  let alice: CreatedUser;
  let aliceAgent: TestAgent;

  beforeAll(async () => {
    google = new FakeGoogle();
    t = await createTestApp({
      overrides: (builder) => builder.overrideProvider(GOOGLE_CLIENT).useValue(google),
    });
    webUrl = (t.app.get(ConfigService).get<string>('WEB_URL') ?? '').replace(/\/+$/, '');
    alice = await createUser(t.prisma, { username: 'alice' });
    aliceAgent = request.agent(t.server);
    await login(aliceAgent, alice.email);
  });

  beforeEach(async () => {
    google.people.clear();
    await t.prisma.identity.deleteMany();
  });

  afterAll(async () => {
    await t.app.close();
  });

  /** The first half: the browser is sent to Google; answers the `state` it must bring back. */
  const start = async (browser: TestAgent, path = '/api/v1/auth/google/start') => {
    const sent = await browser.get(path).expect(302);
    const state = new URL(String(sent.headers.location)).searchParams.get('state') ?? '';
    return state;
  };
  /** The second half: Google sends the browser back with a code; answers where it lands. */
  const comeBack = async (browser: TestAgent, query: string): Promise<string> => {
    const landed = await browser.get(`/api/v1/auth/google/callback?${query}`).expect(302);
    return String(landed.headers.location).replace(webUrl, '');
  };
  /** A whole sign-in of `who` at Google from a browser, and the page it ends on. */
  const signIn = async (browser: TestAgent, who: GoogleProfile, path?: string) => {
    google.people.set(`code-${who.subject}`, who);
    const state = await start(browser, path);
    return comeBack(browser, `code=code-${who.subject}&state=${state}`);
  };
  const PASSWORD = { password: TEST_PASSWORD };
  /**
   * A member's connecting under way in `browser`, as the route leaves it once the password was
   * right: the round trip is begun and its cookie planted (the route itself takes ten requests
   * a minute from one address). Answers the `state` to come back with.
   */
  const connecting = (browser: TestAgent, userId: string): string => {
    const round = t.app.get(GoogleService).begin({ linkUserId: userId });
    if (!round) throw new Error('Google sign-in is off');
    browser.jar.setCookie(
      `google_oauth=${round.cookie}; Path=/api/v1/auth/google`,
      '127.0.0.1',
      '/api/v1/auth/google',
    );
    return new URL(round.url).searchParams.get('state') ?? '';
  };
  const me = async (browser: TestAgent) =>
    meResponseSchema.parse((await browser.get('/api/v1/auth/me').expect(200)).body).user;

  it('says that Google is on, and where it will send people back to', async () => {
    const providers = await request(t.server).get('/api/v1/auth/providers').expect(200);
    expect(authProvidersSchema.parse(providers.body)).toEqual({ google: true });
    await start(request.agent(t.server));
    expect(google.lastRedirectUri).toBe(`${webUrl}/api/v1/auth/google/callback`);
  });

  it('makes an account for a new person: open at once, named after the address, without a password', async () => {
    const browser = request.agent(t.server);
    expect(await signIn(browser, person('nina.new'))).toBe('/');

    const nina = await me(browser);
    expect(nina).toMatchObject({
      email: 'nina.new@gmail.test',
      username: 'nina_new',
      name: 'Nina.new Example',
      hasPassword: false,
      google: { email: 'nina.new@gmail.test' },
    });
    // Google vouched for the address: no waiting room, no mail to confirm.
    expect(nina.emailVerifiedAt).not.toBeNull();

    // The same person again, in another browser: the same account, found by Google's id.
    const other = request.agent(t.server);
    google.people.set('code-again', person('nina.new', { email: 'renamed@gmail.test' }));
    const state = await start(other);
    expect(await comeBack(other, `code=code-again&state=${state}`)).toBe('/');
    expect((await me(other)).id).toBe(nina.id);
    expect(await t.prisma.user.count({ where: { email: 'renamed@gmail.test' } })).toBe(0);

    // A second person whose address makes the same username gets the next one.
    const twin = request.agent(t.server);
    await signIn(
      twin,
      person('nina.new', { subject: 'google-twin', email: 'nina-new@gmail.test' }),
    );
    expect((await me(twin)).username).toBe('nina_new_2');
  });

  it('asks a member without a password to set one wherever the password is asked for', async () => {
    const browser = request.agent(t.server);
    await signIn(browser, person('pat'));
    const pat = await me(browser);

    // There is nothing to sign in with by address, and nothing to confirm with.
    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: pat.email, password: TEST_PASSWORD })
      .expect(401);
    const refusals = await Promise.all([
      browser
        .post('/api/v1/auth/password')
        .send({ currentPassword: TEST_PASSWORD, newPassword: 'Another-pass-2' }),
      browser
        .post('/api/v1/auth/email')
        .send({ newEmail: 'pat@new.test', password: TEST_PASSWORD }),
      browser.post('/api/v1/auth/passkeys/options').send({ password: TEST_PASSWORD }),
      browser.delete('/api/v1/users/me').send({ password: TEST_PASSWORD }),
    ]);
    expect(refusals.map((response) => response.status)).toEqual([400, 400, 400, 400]);
    expect(
      refusals.map((response) => Object.values(apiErrorSchema.parse(response.body).fields ?? {})),
    ).toEqual([[NO_PASSWORD_YET], [NO_PASSWORD_YET], [NO_PASSWORD_YET], [NO_PASSWORD_YET]]);
    // Google is this account's only way in: it stays connected until there is another.
    const stuck = await browser.delete('/api/v1/auth/google').expect(400);
    expect(apiErrorSchema.parse(stuck.body).message).toBe(NO_PASSWORD_YET);

    // The mailed link sets the first password; from then on the account is like any other.
    const token = await t.app.get(EmailTokensService).issue(pat.id, 'password_reset');
    const fresh = request.agent(t.server);
    await fresh
      .post('/api/v1/auth/reset-password')
      .send({ token, newPassword: 'My-first-pass-1' })
      .expect(200);
    expect((await me(fresh)).hasPassword).toBe(true);
    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: pat.email, password: 'My-first-pass-1' })
      .expect(200);
    await fresh.delete('/api/v1/auth/google').expect(204);
  });

  it('never lets Google’s word into an account that exists: its owner connects it from inside', async () => {
    const stranger = request.agent(t.server);
    const hers = person('alice', { email: alice.email });
    expect(await signIn(stranger, hers)).toBe('/login?google=exists');
    await stranger.get('/api/v1/auth/me').expect(401);
    expect(await t.prisma.identity.count()).toBe(0);

    // From her own session: a request the session makes, then the same round trip.
    await request(t.server).post('/api/v1/auth/google/link').send(PASSWORD).expect(401);
    // And with her password, as for a passkey: a session alone adds no way in.
    await aliceAgent.post('/api/v1/auth/google/link').send({}).expect(400);
    const wrong = await aliceAgent
      .post('/api/v1/auth/google/link')
      .send({ password: 'Not-her-password-1' })
      .expect(400);
    expect(apiErrorSchema.parse(wrong.body).fields).toEqual({ password: 'Wrong password' });
    const link = googleLinkSchema.parse(
      (await aliceAgent.post('/api/v1/auth/google/link').send(PASSWORD).expect(200)).body,
    );
    const state = new URL(link.url).searchParams.get('state') ?? '';
    google.people.set('code-alice', hers);
    expect(await comeBack(aliceAgent, `code=code-alice&state=${state}`)).toBe(
      '/settings?google=connected',
    );
    expect(await me(aliceAgent)).toMatchObject({
      google: { email: alice.email },
      hasPassword: true,
    });
    const mail = await waitForEmail(alice.email, /Google sign-in was connected/);
    expect(mail.text).toContain(`The Google account ${alice.email} was just connected to`);

    // Her export says which Google account can sign her in.
    const exported = accountExportSchema.parse(
      (await aliceAgent.get('/api/v1/users/me/export').expect(200)).body,
    );
    expect(exported.google).toEqual({ email: alice.email, connectedAt: expect.any(String) });

    // Now Google signs her in, from any browser.
    const elsewhere = request.agent(t.server);
    expect(await signIn(elsewhere, hers)).toBe('/');
    expect((await me(elsewhere)).id).toBe(alice.id);

    // Disconnected, it is a stranger's sign-in again.
    await aliceAgent.delete('/api/v1/auth/google').expect(204);
    await aliceAgent.delete('/api/v1/auth/google').expect(404);
    expect((await me(aliceAgent)).google).toBeNull();
    await waitForEmail(alice.email, /Google sign-in was disconnected/);
    expect(await signIn(request.agent(t.server), hers)).toBe('/login?google=exists');
  });

  it('disconnects Google when the password is reset: the owner takes the account back whole', async () => {
    const owner = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, owner.email);
    // Somebody at her open session, knowing her password, connects a Google account of their own.
    const intruder = person('intruder');
    google.people.set('code-intruder', intruder);
    const state = connecting(agent, owner.id);
    expect(await comeBack(agent, `code=code-intruder&state=${state}`)).toBe(
      '/settings?google=connected',
    );
    expect(await signIn(request.agent(t.server), intruder)).toBe('/');

    const token = await t.app.get(EmailTokensService).issue(owner.id, 'password_reset');
    const fresh = request.agent(t.server);
    await fresh
      .post('/api/v1/auth/reset-password')
      .send({ token, newPassword: 'Taken-back-pass-1' })
      .expect(200);
    expect((await me(fresh)).google).toBeNull();
    // That Google account is a stranger's again (it would make an account of its own).
    expect(await t.prisma.identity.count({ where: { userId: owner.id } })).toBe(0);
  });

  it('connects a Google account to one member only, and one Google account to a member', async () => {
    const bob = await createUser(t.prisma);
    const bobAgent = request.agent(t.server);
    await login(bobAgent, bob.email);
    const connect = (agent: TestAgent, userId: string, who: GoogleProfile) => {
      google.people.set(`code-${who.subject}`, who);
      const state = connecting(agent, userId);
      return comeBack(agent, `code=code-${who.subject}&state=${state}`);
    };

    expect(await connect(aliceAgent, alice.id, person('shared'))).toBe(
      '/settings?google=connected',
    );
    // Connecting what is connected already changes nothing.
    expect(await connect(aliceAgent, alice.id, person('shared'))).toBe(
      '/settings?google=connected',
    );
    // Somebody else's Google account, and a second one of her own.
    expect(await connect(bobAgent, bob.id, person('shared'))).toBe('/settings?google=taken');
    expect(await connect(aliceAgent, alice.id, person('second'))).toBe('/settings?google=taken');
    expect(await t.prisma.identity.count()).toBe(1);
  });

  it('connects nothing once the session that asked is gone from the browser', async () => {
    const hers = person('alice', { email: alice.email });
    google.people.set('code-alice', hers);
    // She starts connecting, then signs out before Google sends the browser back.
    const browser = request.agent(t.server);
    await login(browser, alice.email);
    const state = connecting(browser, alice.id);
    await browser.post('/api/v1/auth/logout').expect(204);
    expect(await comeBack(browser, `code=code-alice&state=${state}`)).toBe(
      '/settings?google=failed',
    );

    // The same when somebody else signed in there meanwhile: nothing of theirs joins her account.
    const shared = request.agent(t.server);
    await login(shared, alice.email);
    const left = connecting(shared, alice.id);
    await shared.post('/api/v1/auth/logout').expect(204);
    const bob = await createUser(t.prisma);
    await login(shared, bob.email);
    google.people.set('code-bob', person('bob'));
    expect(await comeBack(shared, `code=code-bob&state=${left}`)).toBe('/settings?google=failed');
    expect(await t.prisma.identity.count()).toBe(0);
  });

  it('listens to nothing that does not come back in the browser it was started in', async () => {
    const browser = request.agent(t.server);
    google.people.set('code-eve', person('eve'));
    const state = await start(browser);

    // Another browser with the same answer (a link sent to a victim): no cookie, no sign-in.
    expect(await comeBack(request.agent(t.server), `code=code-eve&state=${state}`)).toBe(
      '/login?google=failed',
    );
    // The right browser with another state.
    expect(await comeBack(browser, 'code=code-eve&state=not-the-state-it-was-given')).toBe(
      '/login?google=failed',
    );
    // The cookie is good for one answer: the round trip above spent it.
    expect(await comeBack(browser, `code=code-eve&state=${state}`)).toBe('/login?google=failed');
    expect(await t.prisma.user.count({ where: { email: 'eve@gmail.test' } })).toBe(0);

    // A code Google does not know, an address Google does not vouch for, a member who said no.
    const again = await start(browser);
    expect(await comeBack(browser, `code=made-up&state=${again}`)).toBe('/login?google=failed');
    expect(await signIn(browser, person('unsure', { emailVerified: false }))).toBe(
      '/login?google=unverified',
    );
    const refused = await start(browser);
    expect(await comeBack(browser, `error=access_denied&state=${refused}`)).toBe(
      '/login?google=cancelled',
    );
    await browser.get('/api/v1/auth/me').expect(401);
  });

  it('keeps a suspended member out, and follows the inviter when an invite started it', async () => {
    const browser = request.agent(t.server);
    await signIn(browser, person('sam'));
    const sam = await me(browser);
    await t.prisma.user.update({ where: { id: sam.id }, data: { suspendedAt: new Date() } });
    expect(await signIn(request.agent(t.server), person('sam'))).toBe('/login?google=suspended');

    const invite = inviteSchema.parse(
      (await aliceAgent.get('/api/v1/invites/me').expect(200)).body,
    );
    const guest = request.agent(t.server);
    expect(
      await signIn(guest, person('ines'), `/api/v1/auth/google/start?invite=${invite.code}`),
    ).toBe('/');
    const ines = await me(guest);
    expect(
      await t.prisma.follow.count({ where: { followerId: ines.id, followeeId: alice.id } }),
    ).toBe(1);
  });
});

describe('sign in with Google, switched off', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('offers nothing and starts nothing without an OAuth client', async () => {
    const providers = await request(t.server).get('/api/v1/auth/providers').expect(200);
    expect(authProvidersSchema.parse(providers.body)).toEqual({ google: false });

    const started = await request(t.server).get('/api/v1/auth/google/start').expect(302);
    expect(String(started.headers.location)).toMatch(/\/login\?google=off$/);
    const back = await request(t.server)
      .get('/api/v1/auth/google/callback?code=x&state=y')
      .expect(302);
    expect(String(back.headers.location)).toMatch(/\/login\?google=off$/);

    const member = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, member.email);
    await agent.post('/api/v1/auth/google/link').expect(400);
    // A member made before Google sign-in existed reads as having a password and no Google.
    const me = meResponseSchema.parse((await agent.get('/api/v1/auth/me').expect(200)).body).user;
    expect(me).toMatchObject({ hasPassword: true, google: null });
  });
});
