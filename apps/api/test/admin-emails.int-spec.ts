import { randomUUID } from 'node:crypto';
import { meResponseSchema } from '@beso/shared';
import request from 'supertest';
import { AdminService } from '../src/admin/admin.service.js';
import { EmailTokensService } from '../src/auth/email-tokens.service.js';
import { type TestApp, createTestApp } from './setup/app.js';
import { TEST_PASSWORD, type TestAgent, createUser, login } from './setup/factories.js';
import { tokenIn, waitForEmail } from './setup/outbox.js';

// The list is read when the app module loads, so it is set before anything is imported.
const previousAdminEmails = vi.hoisted(() => {
  const previous = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = [
    'owner@example.com',
    'later@example.com',
    'squat@example.com',
    'leaving@example.com',
    'Arriving@Example.com',
    'boot-confirmed@example.com',
    'boot-unconfirmed@example.com',
    'boot-unconfirmed-admin@example.com',
  ].join(',');
  return previous;
});

const CONFIRM_SUBJECT = /Confirm your new email/;

const me = async (agent: TestAgent) =>
  meResponseSchema.parse((await agent.get('/api/v1/auth/me').expect(200)).body).user;

/**
 * ADMIN_EMAILS (ADR 0016) names inboxes, and an account is an admin by it only while its address
 * is listed and confirmed (ADR 0033, audit 2026-12-18).
 */
describe('admins from ADMIN_EMAILS', () => {
  let t: TestApp;

  const roleOf = async (id: string) =>
    (await t.prisma.user.findUniqueOrThrow({ where: { id }, select: { role: true } })).role;

  /** A confirmed change of the agent's account to `newEmail`, through the link mailed there. */
  const moveTo = async (agent: TestAgent, newEmail: string) => {
    await agent.post('/api/v1/auth/email').send({ newEmail, password: TEST_PASSWORD }).expect(200);
    const token = tokenIn(await waitForEmail(newEmail, CONFIRM_SUBJECT));
    await request(t.server).post('/api/v1/auth/email/confirm').send({ token }).expect(200);
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
    if (previousAdminEmails === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = previousAdminEmails;
  });

  it('makes a listed, confirmed address an admin at its sign-in', async () => {
    const owner = await createUser(t.prisma, { email: 'owner@example.com' });
    const agent = request.agent(t.server);
    await login(agent, owner.email);
    expect((await me(agent)).role).toBe('admin');
    await agent.get('/api/v1/admin/reports').expect(200);
  });

  it('waits for a listed address to be confirmed, then makes it an admin at the next sign-in', async () => {
    const later = await createUser(t.prisma, { email: 'later@example.com', emailVerifiedAt: null });
    const agent = request.agent(t.server);
    await login(agent, later.email);
    expect((await me(agent)).role).toBe('member');

    const token = await t.app.get(EmailTokensService).issue(later.id, 'verify_email');
    if (!token) throw new Error('no token');
    await agent.post('/api/v1/auth/verify-email').send({ token }).expect(200);
    await login(agent, later.email);
    expect((await me(agent)).role).toBe('admin');
  });

  it('promotes nobody whose listed address was never confirmed, before or after a change of address', async () => {
    // The audit's chain: whoever registers a listed address that has no account yet can sign in
    // (an unconfirmed session, the waiting room) and then move the account to an inbox of their
    // own. The sign-in used to promote the account, and the role stayed with it.
    const squatter = await createUser(t.prisma, {
      email: 'squat@example.com',
      emailVerifiedAt: null,
    });
    const agent = request.agent(t.server);
    await login(agent, squatter.email);
    expect((await me(agent)).role).toBe('member');

    const own = `own-${randomUUID().slice(0, 8)}@example.com`;
    await moveTo(agent, own);
    await login(agent, own);
    expect((await me(agent)).role).toBe('member');
    await agent.get('/api/v1/admin/reports').expect(403);
    expect(await roleOf(squatter.id)).toBe('member');
  });

  it('moves the role with the address when a change of address is confirmed', async () => {
    const admin = await createUser(t.prisma, { email: 'leaving@example.com' });
    const agent = request.agent(t.server);
    await login(agent, admin.email);
    expect((await me(agent)).role).toBe('admin');

    await moveTo(agent, `unlisted-${randomUUID().slice(0, 8)}@example.com`);
    expect(await roleOf(admin.id)).toBe('member');

    // A listed address confirmed through its own inbox is as good as one confirmed at signup.
    await moveTo(agent, 'arriving@example.com');
    expect(await roleOf(admin.id)).toBe('admin');
  });

  it('applies the same rule to everyone at startup', async () => {
    const confirmed = await createUser(t.prisma, { email: 'boot-confirmed@example.com' });
    const unconfirmed = await createUser(t.prisma, {
      email: 'boot-unconfirmed@example.com',
      emailVerifiedAt: null,
    });
    const unconfirmedAdmin = await createUser(t.prisma, {
      email: 'boot-unconfirmed-admin@example.com',
      emailVerifiedAt: null,
    });
    const unlistedAdmin = await createUser(t.prisma);
    await t.prisma.user.updateMany({
      where: { id: { in: [unconfirmedAdmin.id, unlistedAdmin.id] } },
      data: { role: 'admin' },
    });

    await t.app.get(AdminService).onApplicationBootstrap();

    expect(await roleOf(confirmed.id)).toBe('admin');
    expect(await roleOf(unconfirmed.id)).toBe('member');
    expect(await roleOf(unconfirmedAdmin.id)).toBe('member');
    expect(await roleOf(unlistedAdmin.id)).toBe('member');
  });
});
