import { apiErrorSchema } from '@beso/shared';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import {
  TEST_PASSWORD,
  type CreatedUser,
  cookiesFrom,
  createUser,
  login,
} from './setup/factories.js';

/**
 * How sessions end and rotate when things go wrong around them (audit 2026-12-18, ADR 0033): an
 * answer lost on its way, a token left behind in a chain, an ending that meets a rotation.
 */
describe('refresh tokens at the edges', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  /** Signs in without an agent and answers the refresh cookie. */
  const signIn = async (user: CreatedUser): Promise<string> => {
    const response = await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: TEST_PASSWORD })
      .expect(200);
    return cookiesFrom(response.headers['set-cookie']).refresh_token ?? '';
  };
  const refresh = (token: string) =>
    request(t.server).post('/api/v1/auth/refresh').set('Cookie', `refresh_token=${token}`);
  const refreshed = async (token: string): Promise<string> =>
    cookiesFrom((await refresh(token).expect(200)).headers['set-cookie']).refresh_token ?? '';
  const messageOf = (body: unknown) => apiErrorSchema.parse(body).message;

  it('still takes reuse for theft: the old token after the new one was used ends everything', async () => {
    const user = await createUser(t.prisma);
    const first = await signIn(user);
    const second = await refreshed(first);
    const third = await refreshed(second);

    expect(messageOf((await refresh(first).expect(401)).body)).toMatch(/already used/);
    await refresh(third).expect(401);
    expect(await t.prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);
  });

  it('takes the old token again within the minute, its answer lost, as a retry', async () => {
    const user = await createUser(t.prisma);
    const first = await signIn(user);
    // The rotation went through, but its answer (the new cookie) never reached the browser.
    const lost = await refreshed(first);

    const retried = await refreshed(first);
    expect(retried).not.toBe(lost);
    expect(await refreshed(retried)).toBeTruthy();
    // Had the lost token been stolen on its way instead, it shows up later: reuse, as ever.
    expect(messageOf((await refresh(lost).expect(401)).body)).toMatch(/already used/);
    expect(await t.prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);
  });

  it('ends a signed-out session with every token it left behind, and nothing else', async () => {
    const user = await createUser(t.prisma);
    const laptop = await signIn(user);
    const phoneFirst = await signIn(user);
    const phoneNow = await refreshed(phoneFirst);

    await request(t.server)
      .post('/api/v1/auth/logout')
      .set('Cookie', `refresh_token=${phoneNow}`)
      .expect(204);

    // The token the phone left behind, replayed after it signed out: merely invalid. It used to
    // be reuse, which ended the laptop's session too.
    for (const token of [phoneFirst, phoneNow]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      expect(messageOf((await refresh(token).expect(401)).body)).toBe('Invalid refresh token');
    }
    await refresh(laptop).expect(200);
  });

  it('lets no session live through "sign out everywhere" by rotating while it ran', async () => {
    const user = await createUser(t.prisma);
    const laptop = await signIn(user);
    const phone = request.agent(t.server);
    await login(phone, user.email);
    const waiting = async (count: number) => {
      for (let tries = 0; tries < 200; tries += 1) {
        // oxlint-disable-next-line no-await-in-loop -- polling on purpose
        const [row] = await t.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if ((row?.n ?? 0) >= count) return;
        // oxlint-disable-next-line no-await-in-loop -- polling on purpose
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`Never saw ${count} statements waiting for a lock`);
    };

    // Hold the laptop's token row, so its refresh stops in the middle of its transaction.
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = t.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM refresh_tokens WHERE user_id = ${user.id}::uuid FOR UPDATE`;
        await released;
      },
      { timeout: 20_000 },
    );
    const rotating = refresh(laptop).then((response) => response);
    await waiting(1);
    const signingOut = phone.post('/api/v1/auth/logout-all').then((response) => response);
    await waiting(2);
    release();
    await holding;

    const rotated = await rotating;
    expect((await signingOut).status).toBe(204);
    // Whichever came first, nothing of the member's is left: the ending waited for the rotation
    // and deleted the token it wrote too.
    expect(await t.prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);
    if (rotated.status === 200) {
      const fresh = cookiesFrom(rotated.headers['set-cookie']).refresh_token ?? '';
      await refresh(fresh).expect(401);
    }
  });
});
