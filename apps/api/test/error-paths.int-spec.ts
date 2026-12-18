import { apiErrorSchema } from '@beso/shared';
import request from 'supertest';
import { type TestApp, createTestApp } from './setup/app.js';
import { type TestAgent, createUser, login } from './setup/factories.js';

const MISSING = '01a13ed6-d3ec-71cb-b39f-fbc256a29000';

/** Routes whose refusals had no test (review 2026-10-19, coverage §5). */
describe('error paths', () => {
  let t: TestApp;
  let agent: TestAgent;

  beforeAll(async () => {
    t = await createTestApp();
    const me = await createUser(t.prisma);
    agent = request.agent(t.server);
    await login(agent, me.email);
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('404s on an unknown username and on the revisions of an unknown post', async () => {
    const user = await agent.get('/api/v1/users/by-username/nobody_here').expect(404);
    expect(apiErrorSchema.parse(user.body).code).toBe('NOT_FOUND');
    const revisions = await agent.get(`/api/v1/posts/${MISSING}/revisions`).expect(404);
    expect(apiErrorSchema.parse(revisions.body).code).toBe('NOT_FOUND');
  });

  it('404s when clearing a reaction on an unknown comment', async () => {
    const response = await agent.delete(`/api/v1/comments/${MISSING}/reaction`).expect(404);
    expect(apiErrorSchema.parse(response.body).code).toBe('NOT_FOUND');
  });

  it('400s on malformed query parameters, keyed by the parameter', async () => {
    const trending = await agent.get('/api/v1/tags/trending?limit=x').expect(400);
    expect(apiErrorSchema.parse(trending.body).fields).toHaveProperty('limit');
    const suggestions = await agent.get('/api/v1/users/suggestions?limit=0').expect(400);
    expect(apiErrorSchema.parse(suggestions.body).fields).toHaveProperty('limit');
    const activities = await agent.get('/api/v1/activities?cursor=garbage').expect(400);
    expect(apiErrorSchema.parse(activities.body).fields).toHaveProperty('cursor');
  });

  it('400s on a forged cursor the database could not take, instead of a 500', async () => {
    // Audit 2026-12-18: well formed, but the year 0000 or a score past 32 bits.
    const cursor = (text: string) => Buffer.from(text, 'utf8').toString('base64url');
    const post = (await agent.post('/api/v1/posts').send({ content: 'Paged' }).expect(201))
      .body as { id: string };
    const yearZero = cursor(`0000-01-01T00:00:00.000Z|${MISSING}`);
    const hugeScore = cursor(`99999999999|2026-01-01T00:00:00.000Z|${MISSING}`);
    for (const path of [
      `/api/v1/posts?cursor=${yearZero}`,
      `/api/v1/activities?cursor=${yearZero}`,
      `/api/v1/notifications?cursor=${yearZero}`,
      `/api/v1/posts/${post.id}/comments?sort=top&cursor=${hugeScore}`,
      `/api/v1/explore/posts?sort=popular&cursor=${hugeScore}`,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one route after the other
      const response = await agent.get(path);
      expect(response.status, path).toBe(400);
      expect(apiErrorSchema.parse(response.body).fields, path).toEqual({
        cursor: 'Invalid cursor',
      });
    }
  });

  it('signs out cleanly without a refresh cookie', async () => {
    await request(t.server).post('/api/v1/auth/logout').expect(204);
  });
});
