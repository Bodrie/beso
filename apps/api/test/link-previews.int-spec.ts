import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  type LinkCard,
  SOCKET_EVENTS,
  postLinkPayloadSchema,
  postListSchema,
  postSchema,
} from '@beso/shared';
import sharp from 'sharp';
import request from 'supertest';
import { JobsService } from '../src/jobs/jobs.service.js';
import { LinkFetchError } from '../src/links/guarded-http.js';
import { type FetchedPage, LINK_FETCHER, type LinkFetcher } from '../src/links/link-fetcher.js';
import { LinkPreviewsService } from '../src/links/link-previews.service.js';
import { isFetchableUrl } from '../src/links/link-url.js';
import { type TestApp, createTestApp } from './setup/app.js';
import { type CreatedUser, type TestAgent, createUser, login } from './setup/factories.js';
import { connect, connected, sessionFor, waitFor } from './setup/sockets.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const fileOf = (key: string): string => path.join(process.env.UPLOADS_DIR ?? '', key);
const keyOf = (card: LinkCard | null): string =>
  card?.image?.url.split('/').slice(-2).join('/') ?? '';

const picture = (width: number, height: number): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: '#2563eb' } })
    .jpeg()
    .toBuffer();

/**
 * The web, as far as these tests know it: pages and pictures by address, and a count of who
 * was asked. The address rule is the real one; nothing here leaves the machine.
 */
class FakeWeb implements LinkFetcher {
  readonly pages = new Map<string, string | Error>();
  readonly pictures = new Map<string, Buffer | Error>();
  readonly redirects = new Map<string, string>();
  readonly asked: string[] = [];

  accepts(url: URL): boolean {
    return isFetchableUrl(url);
  }

  page(url: URL): Promise<FetchedPage> {
    this.asked.push(url.href);
    const final = new URL(this.redirects.get(url.href) ?? url.href);
    const html = this.pages.get(final.href);
    if (html === undefined) return Promise.reject(new LinkFetchError('status', '404'));
    if (html instanceof Error) return Promise.reject(html);
    return Promise.resolve({ url: final, html });
  }

  picture(url: URL): Promise<Buffer> {
    this.asked.push(url.href);
    const found = this.pictures.get(url.href);
    if (found === undefined) return Promise.reject(new LinkFetchError('status', '404'));
    return found instanceof Error ? Promise.reject(found) : Promise.resolve(found);
  }

  reset(): void {
    this.pages.clear();
    this.pictures.clear();
    this.redirects.clear();
    this.asked.length = 0;
  }
}

const page = (meta: Record<string, string>, title = '') =>
  `<html><head><title>${title}</title>${Object.entries(meta)
    .map(([key, value]) => `<meta property="${key}" content="${value}">`)
    .join('')}</head><body></body></html>`;

describe('link cards (ADR 0024)', () => {
  let t: TestApp;
  let links: LinkPreviewsService;
  let alice: CreatedUser;
  let bob: CreatedUser;
  let asAlice: TestAgent;
  let asBob: TestAgent;
  const web = new FakeWeb();

  beforeAll(async () => {
    t = await createTestApp({
      listen: true,
      overrides: (builder) => builder.overrideProvider(LINK_FETCHER).useValue(web),
    });
    links = t.app.get(LinkPreviewsService);
    alice = await createUser(t.prisma);
    bob = await createUser(t.prisma);
    asAlice = request.agent(t.server);
    asBob = request.agent(t.server);
    await login(asAlice, alice.email);
    await login(asBob, bob.email);
  });

  afterAll(async () => {
    await t.app.close();
  });

  beforeEach(async () => {
    await links.idle();
    web.reset();
    await t.prisma.post.deleteMany();
    await t.prisma.linkPreview.deleteMany();
  });

  const post = async (agent: TestAgent, body: object) =>
    postSchema.parse((await agent.post('/api/v1/posts').send(body).expect(201)).body);
  const read = async (agent: TestAgent, postId: string) =>
    postSchema.parse((await agent.get(`/api/v1/posts/${postId}`).expect(200)).body);
  /** The post as it reads once everything the save started has finished. */
  const settled = async (agent: TestAgent, postId: string) => {
    await links.idle();
    return read(agent, postId);
  };
  const rows = () => t.prisma.linkPreview.findMany({ orderBy: { createdAt: 'asc' } });

  it('reads the page after the save and shows its card to every reader', async () => {
    web.pages.set(
      'https://news.example.org/story',
      page({
        'og:title': 'Bridge reopens &amp; trams return',
        'og:description': 'After two years of works.',
        'og:image': '/media/bridge.jpg',
      }),
    );
    web.pictures.set('https://news.example.org/media/bridge.jpg', await picture(1600, 900));

    const created = await post(asAlice, {
      content: 'Finally! https://news.example.org/story#comments what a day',
    });
    // The answer never waits for the page.
    expect(created.link).toBeNull();

    const mine = await settled(asAlice, created.id);
    expect(mine.link).toMatchObject({
      url: 'https://news.example.org/story',
      site: 'news.example.org',
      title: 'Bridge reopens & trams return',
      description: 'After two years of works.',
      image: { width: 1200, height: 675 },
    });
    // The picture is a copy of ours, re-encoded: the reader's browser asks nobody else.
    const key = keyOf(mine.link);
    expect(key).toMatch(/^link\/[0-9a-f-]{36}\.webp$/);
    expect(existsSync(fileOf(key))).toBe(true);
    const served = await request(t.server).get(`/api/v1/uploads/${key}`).expect(200);
    expect(served.headers['content-type']).toBe('image/webp');
    expect((await sharp(served.body as Buffer).metadata()).format).toBe('webp');
    // No upload row: no member owns it, and none could attach it.
    expect(await t.prisma.upload.count({ where: { key } })).toBe(0);

    expect((await read(asBob, created.id)).link).toEqual(mine.link);
    const feed = postListSchema.parse((await asAlice.get('/api/v1/posts').expect(200)).body);
    expect(feed.items[0]?.link).toEqual(mine.link);
  });

  it('keeps one row per address: the next post has its card at once, and nobody is asked twice', async () => {
    web.pages.set('https://example.org/a', page({ 'og:title': 'Shared' }));

    const first = await post(asAlice, { content: 'https://example.org/a' });
    await links.idle();
    const second = await post(asBob, { content: 'same one: https://example.org/a#top' });

    expect(second.link).toMatchObject({ title: 'Shared', site: 'example.org', image: null });
    await links.idle();
    expect(web.asked).toEqual(['https://example.org/a']);
    expect(await rows()).toHaveLength(1);
    expect((await read(asAlice, first.id)).link).toEqual(second.link);
  });

  it('starts one read for two posts that carry a new address at the same time', async () => {
    web.pages.set('https://example.org/race', page({ 'og:title': 'Once' }));

    const [one, two] = await Promise.all([
      post(asAlice, { content: 'https://example.org/race' }),
      post(asBob, { content: 'https://example.org/race' }),
    ]);

    expect((await settled(asAlice, one.id)).link?.title).toBe('Once');
    expect((await read(asBob, two.id)).link?.title).toBe('Once');
    expect(web.asked).toEqual(['https://example.org/race']);
    expect(await rows()).toHaveLength(1);
  });

  it('draws the card for the first link only, and names the host the page came from', async () => {
    web.redirects.set('https://sho.rt/x1', 'https://www.longname.example.org/articles/1');
    web.pages.set(
      'https://www.longname.example.org/articles/1',
      page({ 'og:site_name': 'PayPal', 'og:title': 'An article' }),
    );
    web.pages.set('https://example.org/second', page({ 'og:title': 'Second' }));

    const created = await post(asAlice, {
      content: 'Read https://sho.rt/x1, then https://example.org/second',
    });

    // The card leads where the post's link leads, and says where that really ends: the page
    // may call itself anything, the host is what it is.
    expect((await settled(asAlice, created.id)).link).toMatchObject({
      url: 'https://sho.rt/x1',
      site: 'longname.example.org',
      title: 'An article',
    });
    expect(web.asked).toEqual(['https://sho.rt/x1']);
  });

  it('has no card for a post that already shows something, nor for our own or private addresses', async () => {
    web.pages.set('https://example.org/a', page({ 'og:title': 'A page' }));
    const original = await post(asBob, { content: 'the original' });

    const withPoll = await post(asAlice, {
      content: 'https://example.org/a ?',
      poll: { options: ['Yes', 'No'], duration: '1d' },
    });
    const quote = await post(asAlice, {
      content: 'look https://example.org/a',
      quotedPostId: original.id,
    });
    const inward = await post(asAlice, {
      content:
        'http://localhost:5173/p/1 http://127.0.0.1/ http://192.168.1.1/admin http://postgres:5432/ http://169.254.169.254/latest/',
    });

    await links.idle();
    for (const created of [withPoll, quote, inward]) {
      // oxlint-disable-next-line no-await-in-loop -- three reads, in order
      expect((await read(asAlice, created.id)).link).toBeNull();
    }
    expect(web.asked).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it('shows no card when the page cannot be read or says nothing, and leaves it alone for a while', async () => {
    web.pages.set('https://example.org/blank', '<html><head></head><body>hi</body></html>');
    web.pages.set('https://example.org/down', new LinkFetchError('timeout'));

    const blank = await post(asAlice, { content: 'https://example.org/blank' });
    const down = await post(asAlice, { content: 'https://example.org/down' });
    const gone = await post(asAlice, { content: 'https://example.org/gone' });

    expect((await settled(asAlice, blank.id)).link).toBeNull();
    expect((await read(asAlice, down.id)).link).toBeNull();
    expect((await read(asAlice, gone.id)).link).toBeNull();
    expect((await rows()).map((row) => row.status)).toEqual(['failed', 'failed', 'failed']);

    // A second post a moment later does not make us ask again; one an hour later does.
    web.pages.set('https://example.org/gone', page({ 'og:title': 'Back' }));
    web.asked.length = 0;
    await post(asBob, { content: 'https://example.org/gone' });
    await links.idle();
    expect(web.asked).toEqual([]);

    await t.prisma.linkPreview.updateMany({
      where: { url: 'https://example.org/gone' },
      data: { checkedAt: new Date(Date.now() - HOUR - MINUTE) },
    });
    const later = await post(asBob, { content: 'https://example.org/gone' });
    expect((await settled(asBob, later.id)).link?.title).toBe('Back');
    // The earlier post has it too: the row is the address's, not the post's.
    expect((await read(asAlice, gone.id)).link?.title).toBe('Back');
  });

  it('keeps a card without a picture that is missing, too small, no picture at all, or not ours to ask for', async () => {
    const cases: Record<string, string> = {
      missing: 'https://example.org/missing.jpg',
      small: 'https://example.org/icon.png',
      fake: 'https://example.org/fake.jpg',
      inward: 'http://192.168.0.10/camera.jpg',
      script: 'javascript:alert(1)',
    };
    web.pictures.set(cases.small ?? '', await picture(120, 120));
    web.pictures.set(cases.fake ?? '', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    const created: Record<string, string> = {};
    for (const [name, image] of Object.entries(cases)) {
      web.pages.set(`https://example.org/${name}`, page({ 'og:title': name, 'og:image': image }));
      // oxlint-disable-next-line no-await-in-loop -- a handful of posts, in order
      created[name] = (await post(asAlice, { content: `https://example.org/${name}` })).id;
    }

    await links.idle();
    for (const [name, postId] of Object.entries(created)) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of reads, in order
      expect((await read(asAlice, postId)).link).toMatchObject({ title: name, image: null });
    }
    // The private address and the script were never asked for.
    expect(web.asked.filter((address) => !address.startsWith('https://example.org/'))).toEqual([]);
    expect((await rows()).filter((row) => row.imageKey !== null)).toEqual([]);
  });

  it('follows the text when the post is edited', async () => {
    web.pages.set('https://example.org/one', page({ 'og:title': 'One' }));
    web.pages.set('https://example.org/two', page({ 'og:title': 'Two' }));
    const created = await post(asAlice, { content: 'https://example.org/one' });
    expect((await settled(asAlice, created.id)).link?.title).toBe('One');

    const edit = (content: string) =>
      asAlice.patch(`/api/v1/posts/${created.id}`).send({ content }).expect(200);

    await edit('rather https://example.org/two');
    expect((await settled(asAlice, created.id)).link?.title).toBe('Two');

    // The same first link, other words around it: the card stays, nobody is asked.
    web.asked.length = 0;
    expect(postSchema.parse((await edit('yes, https://example.org/two !')).body).link?.title).toBe(
      'Two',
    );
    await links.idle();
    expect(web.asked).toEqual([]);

    expect(postSchema.parse((await edit('no link any more')).body).link).toBeNull();
  });

  it('refreshes a card that is a week old when a new post carries the address, replacing the picture', async () => {
    const address = 'https://example.org/live';
    web.pages.set(address, page({ 'og:title': 'Monday', 'og:image': '/monday.jpg' }));
    web.pictures.set('https://example.org/monday.jpg', await picture(800, 400));
    const first = await post(asAlice, { content: address });
    const before = (await settled(asAlice, first.id)).link;
    expect(before?.title).toBe('Monday');

    web.pages.set(address, page({ 'og:title': 'Next Monday', 'og:image': '/next.jpg' }));
    web.pictures.set('https://example.org/next.jpg', await picture(900, 500));
    await t.prisma.linkPreview.updateMany({
      data: { checkedAt: new Date(Date.now() - 7 * DAY - MINUTE) },
    });
    const second = await post(asBob, { content: address });
    // What we had stands in until the page was read again.
    expect(second.link?.title).toBe('Monday');

    const after = (await settled(asBob, second.id)).link;
    expect(after).toMatchObject({ title: 'Next Monday', image: { width: 900, height: 500 } });
    expect((await read(asAlice, first.id)).link).toEqual(after);
    expect(existsSync(fileOf(keyOf(before ?? null)))).toBe(false);
    expect(existsSync(fileOf(keyOf(after)))).toBe(true);

    // A refresh that fails leaves the card as it was.
    web.pages.set(address, new LinkFetchError('status', '503'));
    await t.prisma.linkPreview.updateMany({
      data: { checkedAt: new Date(Date.now() - 7 * DAY - MINUTE) },
    });
    const third = await post(asBob, { content: address });
    expect((await settled(asBob, third.id)).link).toEqual(after);
  });

  it('pushes the card to the author’s tabs once it is read, and to nobody else', async () => {
    web.pages.set('https://example.org/pushed', page({ 'og:title': 'Pushed' }));
    const sockets = await Promise.all(
      [alice, bob].map(async (user) => {
        const socket = connect(t, { token: (await sessionFor(t, user)).token });
        await connected(socket);
        return socket;
      }),
    );
    const [mine, theirs] = sockets;
    if (!mine || !theirs) throw new Error('no sockets');
    const strays: unknown[] = [];
    theirs.on(SOCKET_EVENTS.postLink, (payload) => strays.push(payload));
    try {
      const pushed = waitFor<unknown>(mine, SOCKET_EVENTS.postLink);
      const created = await post(asAlice, { content: 'https://example.org/pushed' });

      const payload = postLinkPayloadSchema.parse(await pushed);
      expect(payload).toMatchObject({ postId: created.id, link: { title: 'Pushed' } });
      expect(payload.link).toEqual((await settled(asAlice, created.id)).link);
      expect(strays).toEqual([]);
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });

  // The daily job (addresses nobody carries any more) is in `jobs.int-spec.ts` with the others;
  // this one needs the web above.
  describe('the frequent job', () => {
    let jobs: JobsService;

    beforeAll(() => {
      jobs = t.app.get(JobsService);
    });

    it('takes up a read that never finished, and gives up one that keeps not finishing', async () => {
      web.pages.set('https://example.org/lost', page({ 'og:title': 'Found again' }));
      const now = new Date();
      const [lost, never, hopeless, running] = await Promise.all(
        [
          // The API restarted under it three minutes ago.
          {
            url: 'https://example.org/lost',
            attempts: 1,
            checkedAt: new Date(now.getTime() - 3 * MINUTE),
          },
          // The line was full: no read ever started.
          { url: 'https://example.org/never', createdAt: new Date(now.getTime() - 3 * MINUTE) },
          // Three starts and no finish: whatever this page does to us, it does it no more.
          {
            url: 'https://example.org/hopeless',
            attempts: 3,
            checkedAt: new Date(now.getTime() - 3 * MINUTE),
          },
          // Under way right now: not ours to touch.
          { url: 'https://example.org/running', attempts: 1, checkedAt: now },
        ].map((data) => t.prisma.linkPreview.create({ data })),
      );
      const carrier = await t.prisma.post.create({
        data: { authorId: alice.id, content: 'https://example.org/lost', linkPreviewId: lost?.id },
      });

      await jobs.runFrequent(now);

      const status = async (id: string | undefined) =>
        (await t.prisma.linkPreview.findUniqueOrThrow({ where: { id } })).status;
      expect(await status(lost?.id)).toBe('ready');
      expect(await status(never?.id)).toBe('failed');
      expect(await status(hopeless?.id)).toBe('failed');
      expect(await status(running?.id)).toBe('pending');
      expect(web.asked.toSorted()).toEqual([
        'https://example.org/lost',
        'https://example.org/never',
      ]);
      expect((await read(asAlice, carrier.id)).link?.title).toBe('Found again');
    });
  });
});

describe('link cards switched off', () => {
  let t: TestApp;

  beforeAll(async () => {
    // The test environment has no `LINK_PREVIEWS`, which outside development means off.
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('reads nothing new and still shows the cards it has', async () => {
    const links = t.app.get(LinkPreviewsService);
    expect(links.enabled).toBe(false);
    const alice = await createUser(t.prisma);
    const agent = request.agent(t.server);
    await login(agent, alice.email);
    await t.prisma.linkPreview.create({
      data: {
        url: 'https://example.org/known',
        status: 'ready',
        site: 'example.org',
        title: 'Known',
        checkedAt: new Date(),
      },
    });

    const known = await agent
      .post('/api/v1/posts')
      .send({ content: 'https://example.org/known' })
      .expect(201);
    const fresh = await agent
      .post('/api/v1/posts')
      .send({ content: 'https://example.org/new' })
      .expect(201);

    expect(postSchema.parse(known.body).link?.title).toBe('Known');
    expect(postSchema.parse(fresh.body).link).toBeNull();
    expect(await t.prisma.linkPreview.count()).toBe(1);
    expect(await links.retryPending(new Date(Date.now() + DAY))).toBe(0);
  });
});
