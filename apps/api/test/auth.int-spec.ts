import { apiErrorSchema, authResponseSchema } from '@beso/shared';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import { CREDENTIAL_THROTTLE } from '../src/auth/credential-throttle.js';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import {
  TEST_PASSWORD,
  cookiesFrom,
  createUser,
  login,
  setCookieHeader,
} from './setup/factories.js';

describe('auth', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  describe('POST /auth/register', () => {
    it('creates the account, normalises identifiers and starts a session', async () => {
      const agent = request.agent(t.server);
      const response = await agent
        .post('/api/v1/auth/register')
        .send({
          email: ' New@Example.com ',
          username: 'NewUser',
          name: ' New User ',
          password: TEST_PASSWORD,
        })
        .expect(201);

      const { user } = authResponseSchema.parse(response.body);
      expect(user).toMatchObject({
        email: 'new@example.com',
        username: 'newuser',
        name: 'New User',
      });
      expect(user.counts).toEqual({ posts: 0, followers: 0, following: 0 });

      const access = setCookieHeader(response.headers['set-cookie'], 'access_token');
      const refresh = setCookieHeader(response.headers['set-cookie'], 'refresh_token');
      expect(access).toMatch(/HttpOnly/);
      expect(access).toMatch(/Path=\//);
      expect(access).toMatch(/SameSite=Lax/);
      expect(refresh).toMatch(/Path=\/api\/v1\/auth/);

      const me = await agent.get('/api/v1/auth/me').expect(200);
      expect(me.body.user.id).toBe(user.id);
    });

    it('rejects a taken email or username with field errors', async () => {
      const existing = await createUser(t.prisma);
      const response = await request(t.server)
        .post('/api/v1/auth/register')
        .send({
          email: existing.email,
          username: existing.username,
          name: 'Dup',
          password: TEST_PASSWORD,
        })
        .expect(409);

      const error = apiErrorSchema.parse(response.body);
      expect(error.code).toBe('CONFLICT');
      expect(Object.keys(error.fields ?? {})).toEqual(['email', 'username']);
    });

    it('validates the payload', async () => {
      const response = await request(t.server)
        .post('/api/v1/auth/register')
        .send({ email: 'nope', username: 'a b', name: '', password: 'short' })
        .expect(400);

      const error = apiErrorSchema.parse(response.body);
      expect(error.code).toBe('VALIDATION_ERROR');
      // Sentences a form can show as they are, never zod's own wording.
      expect(error.fields).toEqual({
        email: 'Enter a valid email address',
        username: 'A username can only have lowercase letters, digits and underscores',
        name: 'Enter your name',
        password:
          'Your password needs at least 8 characters, one uppercase letter, one number and one symbol, like ! or #',
      });
    });

    it('holds a new password to the rules and says what is missing', async () => {
      const send = (password: string) =>
        request(t.server)
          .post('/api/v1/auth/register')
          .send({ email: 'rules@example.com', username: 'rules', name: 'Rules', password });

      const refused = [
        ['password1234', 'Your password needs one uppercase letter and one symbol, like ! or #'],
        ['Password!!!!', 'Your password needs one number'],
        ['Pass1!', 'Your password needs at least 8 characters'],
        [`Aa1!${'x'.repeat(125)}`, 'Your password is too long (maximum 128 characters)'],
      ] as const;
      const answers = await Promise.all(refused.map(([password]) => send(password).expect(400)));
      expect(answers.map((answer) => apiErrorSchema.parse(answer.body).fields)).toEqual(
        refused.map(([, message]) => ({ password: message })),
      );
      await send('Aa1!aaaa').expect(201);
    });
  });

  describe('POST /auth/login', () => {
    it('signs in with the right password', async () => {
      const user = await createUser(t.prisma);
      const agent = request.agent(t.server);
      const response = await agent
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD })
        .expect(200);

      expect(authResponseSchema.parse(response.body).user.id).toBe(user.id);
      await agent.get('/api/v1/auth/me').expect(200);
    });

    it('answers wrong passwords and unknown emails identically', async () => {
      const user = await createUser(t.prisma);
      const wrong = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: 'nope-nope' })
        .expect(401);
      const unknown = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: 'ghost@example.com', password: 'nope-nope' })
        .expect(401);

      expect(apiErrorSchema.parse(wrong.body).message).toBe('Invalid email or password');
      expect(unknown.body.message).toBe(wrong.body.message);
      expect(wrong.headers['set-cookie']).toBeUndefined();
    });

    it('keeps a password from before the rules working, and refuses an endless one in plain words', async () => {
      const user = await createUser(t.prisma);
      await t.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await argon2.hash('oldandweak', { type: argon2.argon2id }) },
      });
      await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: 'oldandweak' })
        .expect(200);

      const endless = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: 'x'.repeat(129) })
        .expect(400);
      expect(apiErrorSchema.parse(endless.body).fields).toEqual({
        password: 'This password is too long (maximum 128 characters)',
      });
    });
  });

  describe('session', () => {
    it('rejects requests without a session', async () => {
      const response = await request(t.server).get('/api/v1/auth/me').expect(401);
      expect(apiErrorSchema.parse(response.body).code).toBe('UNAUTHORIZED');
    });

    it('rejects a correctly signed token without a subject and a token for a deleted account', async () => {
      const jwt = t.app.get(JwtService);
      await request(t.server)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${await jwt.signAsync({ role: 'admin' })}`)
        .expect(401);

      const ghost = await createUser(t.prisma);
      const token = await jwt.signAsync({ sub: ghost.id });
      await t.prisma.user.delete({ where: { id: ghost.id } });
      const response = await request(t.server)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
      expect(apiErrorSchema.parse(response.body).code).toBe('UNAUTHORIZED');
    });

    it('accepts the access token as a Bearer header too', async () => {
      const user = await createUser(t.prisma);
      const loginResponse = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD });
      const { access_token: accessToken } = cookiesFrom(loginResponse.headers['set-cookie']);

      await request(t.server)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      await request(t.server)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer not-a-token')
        .expect(401);
    });
  });

  describe('POST /auth/refresh', () => {
    it('rotates the refresh token and detects reuse of the old one', async () => {
      const user = await createUser(t.prisma);
      const first = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD });
      const oldRefresh = cookiesFrom(first.headers['set-cookie']).refresh_token;

      const rotated = await request(t.server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${oldRefresh}`)
        .expect(200);
      const newRefresh = cookiesFrom(rotated.headers['set-cookie']).refresh_token;
      expect(newRefresh).toBeDefined();
      expect(newRefresh).not.toBe(oldRefresh);
      const newest = cookiesFrom(
        (
          await request(t.server)
            .post('/api/v1/auth/refresh')
            .set('Cookie', `refresh_token=${newRefresh}`)
            .expect(200)
        ).headers['set-cookie'],
      ).refresh_token;

      // Replaying a rotated token whose successor was used is treated as theft: every session
      // is revoked. (Right after its rotation, with the successor unused, it is a retry whose
      // answer was lost: test/sessions-race.int-spec.ts.)
      await request(t.server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${oldRefresh}`)
        .expect(401);
      await request(t.server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${newest}`)
        .expect(401);
    });

    it('rejects an expired refresh token', async () => {
      const user = await createUser(t.prisma);
      const loginResponse = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD });
      const refresh = cookiesFrom(loginResponse.headers['set-cookie']).refresh_token;
      await t.prisma.refreshToken.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const response = await request(t.server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${refresh}`)
        .expect(401);
      expect(apiErrorSchema.parse(response.body).message).toBe('Refresh token expired');
    });

    it('fails without a cookie and clears cookies on failure', async () => {
      const response = await request(t.server).post('/api/v1/auth/refresh').expect(401);
      expect(apiErrorSchema.parse(response.body).code).toBe('UNAUTHORIZED');
      expect(setCookieHeader(response.headers['set-cookie'], 'access_token')).toMatch(
        /Expires=Thu, 01 Jan 1970/,
      );
    });
  });

  describe('logout', () => {
    it('deletes the refresh token and clears both cookies; a replayed logged-out token is merely invalid', async () => {
      const user = await createUser(t.prisma);
      const phone = request.agent(t.server);
      const laptopLogin = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD })
        .expect(200);
      const laptopRefresh = cookiesFrom(laptopLogin.headers['set-cookie']).refresh_token;
      const phoneLogin = await phone
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD })
        .expect(200);
      const phoneRefresh = cookiesFrom(phoneLogin.headers['set-cookie']).refresh_token;

      const response = await phone.post('/api/v1/auth/logout').expect(204);
      expect(setCookieHeader(response.headers['set-cookie'], 'access_token')).toMatch(
        /Expires=Thu, 01 Jan 1970/,
      );
      expect(setCookieHeader(response.headers['set-cookie'], 'refresh_token')).toMatch(
        /Expires=Thu, 01 Jan 1970/,
      );
      expect(await t.prisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);

      const replay = await request(t.server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${phoneRefresh}`)
        .expect(401);
      expect(apiErrorSchema.parse(replay.body).message).toBe('Invalid refresh token');
      // The laptop keeps working: logging out one device never revokes the others.
      await request(t.server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${laptopRefresh}`)
        .expect(200);
    });

    it('logout-all ends every session of the user', async () => {
      const user = await createUser(t.prisma);
      const phone = request.agent(t.server);
      const laptop = request.agent(t.server);
      await login(phone, user.email);
      await login(laptop, user.email);

      await phone.post('/api/v1/auth/logout-all').expect(204);

      await laptop.post('/api/v1/auth/refresh').expect(401);
      expect(await t.prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);
    });

    it('after logout-all, a leftover token cannot end the session that signs in next', async () => {
      const user = await createUser(t.prisma);
      const phone = request.agent(t.server);
      const laptopLogin = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD })
        .expect(200);
      const leftover = cookiesFrom(laptopLogin.headers['set-cookie']).refresh_token;
      await login(phone, user.email);

      await phone.post('/api/v1/auth/logout-all').expect(204);
      await login(phone, user.email);

      // Replayed as often as anyone likes: merely invalid, never "reuse" that revokes the rest.
      for (let i = 0; i < 2; i += 1) {
        // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
        const replay = await request(t.server)
          .post('/api/v1/auth/refresh')
          .set('Cookie', `refresh_token=${leftover}`)
          .expect(401);
        expect(apiErrorSchema.parse(replay.body).message).toBe('Invalid refresh token');
      }
      await phone.post('/api/v1/auth/refresh').expect(200);
    });

    // Here rather than under "password change": that app's 5-per-minute limit on the route is
    // used up by the tests there.
    it('a password change keeps the changing session whatever the other devices present afterwards', async () => {
      const user = await createUser(t.prisma);
      const laptop = request.agent(t.server);
      await login(laptop, user.email);
      const phoneLogin = await request(t.server)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: TEST_PASSWORD })
        .expect(200);
      const phoneFirst = cookiesFrom(phoneLogin.headers['set-cookie']).refresh_token;
      // The phone has rotated once, so it holds a live token and left a rotated one behind.
      const rotated = await request(t.server)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${phoneFirst}`)
        .expect(200);
      const phoneCurrent = cookiesFrom(rotated.headers['set-cookie']).refresh_token;

      await laptop
        .post('/api/v1/auth/password')
        .send({ currentPassword: TEST_PASSWORD, newPassword: 'NewPassword456!' })
        .expect(204);

      // The realistic order: the phone notices first (its access token ran out), with both tokens.
      for (const token of [phoneCurrent, phoneFirst]) {
        // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
        const refused = await request(t.server)
          .post('/api/v1/auth/refresh')
          .set('Cookie', `refresh_token=${token}`)
          .expect(401);
        expect(apiErrorSchema.parse(refused.body).message).toBe('Invalid refresh token');
      }
      await laptop.post('/api/v1/auth/refresh').expect(200);
      await laptop.get('/api/v1/auth/me').expect(200);
    });
  });
});

describe('password change', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('switches the password, keeps the current session and ends the others', async () => {
    const user = await createUser(t.prisma);
    const laptop = request.agent(t.server);
    const phone = request.agent(t.server);
    await login(laptop, user.email);
    await login(phone, user.email);

    await laptop
      .post('/api/v1/auth/password')
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'NewPassword456!' })
      .expect(204);

    // Old credentials are gone, new ones work.
    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: TEST_PASSWORD })
      .expect(401);
    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'NewPassword456!' })
      .expect(200);

    // The device that changed it keeps refreshing; the other one is out.
    await laptop.post('/api/v1/auth/refresh').expect(200);
    await phone.post('/api/v1/auth/refresh').expect(401);
  });

  it('rejects a wrong current password and a reused one as field errors', async () => {
    const user = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);

    const wrong = apiErrorSchema.parse(
      (
        await agent
          .post('/api/v1/auth/password')
          .send({ currentPassword: 'not-it', newPassword: 'NewPassword456!' })
          .expect(400)
      ).body,
    );
    expect(wrong.code).toBe('VALIDATION_ERROR');
    expect(wrong.fields).toHaveProperty('currentPassword');

    const same = apiErrorSchema.parse(
      (
        await agent
          .post('/api/v1/auth/password')
          .send({ currentPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD })
          .expect(400)
      ).body,
    );
    expect(same.fields).toEqual({
      newPassword: 'Your new password must be different from your current one',
    });

    const short = apiErrorSchema.parse(
      (
        await agent
          .post('/api/v1/auth/password')
          .send({ currentPassword: TEST_PASSWORD, newPassword: 'short' })
          .expect(400)
      ).body,
    );
    expect(short.fields).toEqual({
      newPassword:
        'Your password needs at least 8 characters, one uppercase letter, one number and one symbol, like ! or #',
    });
    await request(t.server)
      .post('/api/v1/auth/password')
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'NewPassword456!' })
      .expect(401);
  });
});

describe('auth throttling', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await createTestApp({ listen: true });
  });

  afterEach(async () => {
    await t.app.close();
  });

  const attempt = (email: string) =>
    request(t.server).post('/api/v1/auth/login').send({ email, password: 'wrong-pass' });

  it('limits attempts against one account from one address', async () => {
    for (let i = 0; i < CREDENTIAL_THROTTLE.perAccount.limit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
      await attempt('ghost@example.com').expect(401);
    }
    const blocked = await attempt('ghost@example.com').expect(429);
    expect(apiErrorSchema.parse(blocked.body).code).toBe('TOO_MANY_REQUESTS');
    // A different account from the same address still has its own budget...
    await attempt('other@example.com').expect(401);
  });

  it('...but one address cannot try unlimited accounts', async () => {
    for (let i = 0; i < CREDENTIAL_THROTTLE.perAddress.limit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
      await attempt(`user${i}@example.com`).expect(401);
    }
    const blocked = await attempt('one-more@example.com').expect(429);
    expect(apiErrorSchema.parse(blocked.body).code).toBe('TOO_MANY_REQUESTS');
  });

  it('does not let a spoofed X-Forwarded-For escape the limit when no proxy is trusted', async () => {
    for (let i = 0; i < CREDENTIAL_THROTTLE.perAccount.limit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sequential on purpose
      await attempt('target@example.com').set('X-Forwarded-For', `10.0.0.${i}`).expect(401);
    }
    await attempt('target@example.com').set('X-Forwarded-For', '10.0.0.99').expect(429);
  });
});
