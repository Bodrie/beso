import { randomUUID } from 'node:crypto';
import { apiErrorSchema, meResponseSchema, sessionListSchema } from '@beso/shared';
import request from 'supertest';
import { EMAIL_TOKEN_POLICY, EmailTokensService } from '../src/auth/email-tokens.service.js';
import { type TestApp, createTestApp } from './setup/app.js';
import {
  TEST_PASSWORD,
  type CreatedUser,
  type TestAgent,
  createUser,
  login,
} from './setup/factories.js';
import { readOutbox, tokenIn, waitForEmail, waitForEmails } from './setup/outbox.js';

const CONFIRM_SUBJECT = /Confirm your new email/;
const NOTICE_SUBJECT = /asked to change the email/;
const CHANGED_SUBJECT = /email address of your .* was changed/;

const me = async (agent: TestAgent) =>
  meResponseSchema.parse((await agent.get('/api/v1/auth/me').expect(200)).body).user;

// Each describe boots its own app: POST /auth/email allows five a minute per address.
describe('email change (ADR 0010 amendment)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('moves the account to a new address through a link mailed there, telling the old one', async () => {
    const user = await createUser(t.prisma);
    const other = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);
    const newEmail = `new-${randomUUID().slice(0, 8)}@example.com`;

    const taken = await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: other.email, password: TEST_PASSWORD })
      .expect(409);
    expect(apiErrorSchema.parse(taken.body).fields).toHaveProperty('newEmail');
    const wrong = await agent
      .post('/api/v1/auth/email')
      .send({ newEmail, password: 'not-it' })
      .expect(400);
    expect(apiErrorSchema.parse(wrong.body).fields).toHaveProperty('password');
    const same = await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: user.email, password: TEST_PASSWORD })
      .expect(400);
    expect(apiErrorSchema.parse(same.body).fields).toHaveProperty('newEmail');

    const asked = await agent
      .post('/api/v1/auth/email')
      .send({ newEmail, password: TEST_PASSWORD })
      .expect(200);
    expect(meResponseSchema.parse(asked.body).user).toMatchObject({
      email: user.email,
      pendingEmail: newEmail,
    });
    const mail = await waitForEmail(newEmail, CONFIRM_SUBJECT);
    expect(mail.text).toContain('http://localhost:5173/confirm-email?token=');
    expect((await waitForEmail(user.email, NOTICE_SUBJECT)).text).toContain(newEmail);

    await agent.post('/api/v1/auth/email/resend').expect(204);
    expect(await waitForEmails(newEmail, CONFIRM_SUBJECT, 2)).toHaveLength(2);
    const latest = (await waitForEmails(newEmail, CONFIRM_SUBJECT, 2)).at(-1);
    if (!latest) throw new Error('no mail');

    // The link works from anywhere and signs nobody in; the old link was replaced.
    await request(t.server)
      .post('/api/v1/auth/email/confirm')
      .send({ token: tokenIn(mail) })
      .expect(400);
    const done = await request(t.server)
      .post('/api/v1/auth/email/confirm')
      .send({ token: tokenIn(latest) })
      .expect(200);
    expect(done.body).toEqual({ email: newEmail });
    expect(done.headers['set-cookie']).toBeUndefined();
    expect(await me(agent)).toMatchObject({ email: newEmail, pendingEmail: null });
    expect((await waitForEmail(user.email, CHANGED_SUBJECT)).text).toContain(newEmail);
    await request(t.server)
      .post('/api/v1/auth/email/confirm')
      .send({ token: tokenIn(latest) })
      .expect(400);

    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: TEST_PASSWORD })
      .expect(401);
    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: newEmail, password: TEST_PASSWORD })
      .expect(200);
  });

  it('opens a waiting account through the new address, from the waiting room', async () => {
    const waiting = await createUser(t.prisma, { emailVerifiedAt: null });
    const agent = request.agent(t.server);
    await login(agent, waiting.email);
    await agent.get('/api/v1/posts').expect(403);
    const newEmail = `right-${randomUUID().slice(0, 8)}@example.com`;
    await agent.post('/api/v1/auth/email').send({ newEmail, password: TEST_PASSWORD }).expect(200);
    const mail = await waitForEmail(newEmail, CONFIRM_SUBJECT);
    await request(t.server)
      .post('/api/v1/auth/email/confirm')
      .send({ token: tokenIn(mail) })
      .expect(200);
    // Confirmed through the new address: the account is open after a refresh.
    await agent.post('/api/v1/auth/refresh').expect(200);
    expect((await me(agent)).emailVerifiedAt).not.toBeNull();
    await agent.get('/api/v1/posts').expect(200);
  });
});

describe('a pending change that is cancelled or overtaken', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('is dropped, and its link no longer works', async () => {
    const user = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);

    const first = `first-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: first, password: TEST_PASSWORD })
      .expect(200);
    const firstMail = await waitForEmail(first, CONFIRM_SUBJECT);
    const cancelled = await agent.delete('/api/v1/auth/email').expect(200);
    expect(meResponseSchema.parse(cancelled.body).user.pendingEmail).toBeNull();
    await request(t.server)
      .post('/api/v1/auth/email/confirm')
      .send({ token: tokenIn(firstMail) })
      .expect(400);
    await agent.post('/api/v1/auth/email/resend').expect(400);

    // Taken by someone else between the request and the link: the change is dropped.
    const second = `second-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: second, password: TEST_PASSWORD })
      .expect(200);
    const secondMail = await waitForEmail(second, CONFIRM_SUBJECT);
    await createUser(t.prisma, { email: second });
    await request(t.server)
      .post('/api/v1/auth/email/confirm')
      .send({ token: tokenIn(secondMail) })
      .expect(409);
    expect((await me(agent)).pendingEmail).toBeNull();
    const changed = (await readOutbox()).filter(
      (m) => m.to === user.email && CHANGED_SUBJECT.test(m.subject),
    );
    expect(changed).toEqual([]);
  });
});

describe('a change of address and the password', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const confirm = (token: string | null) =>
    request(t.server).post('/api/v1/auth/email/confirm').send({ token });

  it('a new password, changed or reset, cancels a change that was waiting', async () => {
    const user = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);

    // Whoever asked knew the password; the owner answers the notice by changing it.
    const first = `first-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: first, password: TEST_PASSWORD })
      .expect(200);
    const firstMail = await waitForEmail(first, CONFIRM_SUBJECT);
    await agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'Changed-pass-1' })
      .expect(204);
    expect((await me(agent)).pendingEmail).toBeNull();
    await confirm(tokenIn(firstMail)).expect(400);
    await agent.post('/api/v1/auth/email/resend').expect(400);

    // Or by the link the notice points to, without knowing the password any more.
    const second = `second-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: second, password: 'Changed-pass-1' })
      .expect(200);
    const secondMail = await waitForEmail(second, CONFIRM_SUBJECT);
    const resetLink = await t.app.get(EmailTokensService).issue(user.id, 'password_reset');
    const owner = request.agent(t.server);
    const session = await owner
      .post('/api/v1/auth/reset-password')
      .send({ token: resetLink, newPassword: 'Reset-pass-2' })
      .expect(200);
    expect(meResponseSchema.parse(session.body).user).toMatchObject({
      email: user.email,
      pendingEmail: null,
    });
    await confirm(tokenIn(secondMail)).expect(400);
    expect((await me(owner)).email).toBe(user.email);
  });

  it('a confirmed change spends the reset links that were mailed to the old address', async () => {
    const user = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);
    const mailedToOldAddress = await t.app.get(EmailTokensService).issue(user.id, 'password_reset');

    const next = `next-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: next, password: TEST_PASSWORD })
      .expect(200);
    await confirm(tokenIn(await waitForEmail(next, CONFIRM_SUBJECT))).expect(200);

    const refused = await request(t.server)
      .post('/api/v1/auth/reset-password')
      .send({ token: mailedToOldAddress, newPassword: 'Not-the-owner-3' })
      .expect(400);
    expect(apiErrorSchema.parse(refused.body).fields).toHaveProperty('token');
    await request(t.server)
      .post('/api/v1/auth/login')
      .send({ email: next, password: TEST_PASSWORD })
      .expect(200);
  });
});

// Audit 2026-12-18: a link proves its own inbox, so it confirms the address it was mailed to and
// no other. Before, it confirmed whatever was pending when it was opened, and a request refused
// at the hourly cap still left its address pending: anyone could take an address nobody had
// registered, confirmed, without a mail ever reaching it.
describe('a change-of-address link and the address it was mailed to', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const confirm = (token: string | null) =>
    request(t.server).post('/api/v1/auth/email/confirm').send({ token });

  it('a request refused at the hourly cap changes nothing, so no earlier link confirms its address', async () => {
    const user = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);
    // The hour's earlier requests, all but the last one the cap allows.
    const tokens = t.app.get(EmailTokensService);
    for (let i = 1; i < EMAIL_TOKEN_POLICY.change_email.perHour; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as a member asks
      await tokens.issue(user.id, 'change_email', new Date(), `earlier-${i}@example.com`);
    }
    const mine = `mine-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: mine, password: TEST_PASSWORD })
      .expect(200);
    const mineMail = await waitForEmail(mine, CONFIRM_SUBJECT);

    const someoneElses = `someone-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: someoneElses, password: TEST_PASSWORD })
      .expect(429);
    expect((await me(agent)).pendingEmail).toBe(mine);

    await confirm(tokenIn(mineMail)).expect(200);
    expect(await me(agent)).toMatchObject({ email: mine, pendingEmail: null });
    expect((await readOutbox()).filter((m) => m.to === someoneElses)).toEqual([]);
  });

  it('confirms its address only while that address is the one waiting', async () => {
    const user = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);
    const mailed = `mailed-${randomUUID().slice(0, 8)}@example.com`;
    await agent
      .post('/api/v1/auth/email')
      .send({ newEmail: mailed, password: TEST_PASSWORD })
      .expect(200);
    const mail = await waitForEmail(mailed, CONFIRM_SUBJECT);

    // Another address is waiting now and this link was not voided (two requests that crossed).
    const other = `other-${randomUUID().slice(0, 8)}@example.com`;
    await t.prisma.user.update({ where: { id: user.id }, data: { pendingEmail: other } });
    const refused = await confirm(tokenIn(mail)).expect(400);
    expect(apiErrorSchema.parse(refused.body).fields).toHaveProperty('token');
    expect(await me(agent)).toMatchObject({ email: user.email, pendingEmail: other });
  });

  it('confirms nothing with a link that carries no address (mailed before links kept one)', async () => {
    const user = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, user.email);
    const pending = `pending-${randomUUID().slice(0, 8)}@example.com`;
    await t.prisma.user.update({ where: { id: user.id }, data: { pendingEmail: pending } });
    const linkWithoutAddress = await t.app.get(EmailTokensService).issue(user.id, 'change_email');

    await confirm(linkWithoutAddress).expect(400);
    expect(await me(agent)).toMatchObject({ email: user.email, pendingEmail: pending });
  });
});

describe('sessions (ADR 0010 amendment)', () => {
  let t: TestApp;
  let user: CreatedUser;

  beforeAll(async () => {
    t = await createTestApp();
    user = await createUser(t.prisma);
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('lists the signed-in devices, marks this one, keeps a session across rotation and ends one', async () => {
    const windows = request.agent(t.server);
    await windows
      .post('/api/v1/auth/login')
      .set(
        'User-Agent',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      )
      .send({ email: user.email, password: TEST_PASSWORD })
      .expect(200);
    const linux = request.agent(t.server);
    await linux
      .post('/api/v1/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0')
      .send({ email: user.email, password: TEST_PASSWORD })
      .expect(200);

    const seen = sessionListSchema.parse(
      (await windows.get('/api/v1/auth/sessions').expect(200)).body,
    );
    expect(seen.items.map((s) => [s.browser, s.os, s.current])).toEqual([
      ['Firefox', 'Linux', false],
      ['Chrome', 'Windows', true],
    ]);
    expect(seen.items[0]?.ip).toMatch(/\.x$/);
    const mine = seen.items[1];
    const theirs = seen.items[0];
    if (!mine || !theirs) throw new Error('two sessions expected');

    // A rotated token is the same session: same start, a newer "last active".
    await windows.post('/api/v1/auth/refresh').expect(200);
    const after = sessionListSchema.parse(
      (await windows.get('/api/v1/auth/sessions').expect(200)).body,
    );
    expect(after.items).toHaveLength(2);
    const rotated = after.items.find((s) => s.current);
    if (!rotated) throw new Error('this session expected');
    expect(rotated.createdAt).toBe(mine.createdAt);
    expect(rotated.lastUsedAt >= mine.lastUsedAt).toBe(true);
    // And it keeps its name: a session is its sign-in, not the token of the moment (ADR 0031).
    expect(rotated.id).toBe(mine.id);

    // The other device goes on working and renews its token after the list above was read. The
    // row on that list still ends it, and at once: its fresh access token is refused with the
    // next request, there is no new one to be had, and this device is not touched.
    await linux.post('/api/v1/auth/refresh').expect(200);
    await linux.get('/api/v1/auth/me').expect(200);
    await windows.delete(`/api/v1/auth/sessions/${theirs.id}`).expect(204);
    await linux.get('/api/v1/auth/me').expect(401);
    await linux.get('/api/v1/posts').expect(401);
    await linux.post('/api/v1/auth/refresh').expect(401);
    expect(await t.prisma.refreshToken.count({ where: { userId: user.id } })).toBe(2);
    await windows.get('/api/v1/auth/me').expect(200);
    await windows.delete(`/api/v1/auth/sessions/${theirs.id}`).expect(404);
    const left = sessionListSchema.parse(
      (await windows.get('/api/v1/auth/sessions').expect(200)).body,
    );
    expect(left.items.map((s) => s.current)).toEqual([true]);
  });

  it('counts a session as over once its refresh token ran out: what the list leaves out opens nothing', async () => {
    const member = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await agent
      .post('/api/v1/auth/login')
      .send({ email: member.email, password: TEST_PASSWORD })
      .expect(200);
    await agent.get('/api/v1/auth/me').expect(200);

    // The access token in the agent's jar has minutes left; the session behind it has none.
    await t.prisma.refreshToken.updateMany({
      where: { userId: member.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await agent.get('/api/v1/auth/me').expect(401);
    await agent.post('/api/v1/auth/refresh').expect(401);
  });
});
