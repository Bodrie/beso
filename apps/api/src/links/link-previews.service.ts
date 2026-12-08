import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { LINK_PICTURE_KIND, firstLink } from '@beso/shared';
import { AssetsService } from '../assets/assets.service.js';
import type { Env } from '../config/env.js';
import { PostLinkResolvedEvent } from '../events/post.events.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ImageProcessor, LINK_PICTURE } from '../uploads/image-processor.js';
import { STORAGE, type StorageService } from '../uploads/storage.js';
import { LinkFetchError } from './guarded-http.js';
import { LINK_FETCHER, type LinkFetcher } from './link-fetcher.js';
import { cardAddress, siteOf } from './link-url.js';
import { linkCardSelect, toLinkCard } from './links.mapper.js';
import { readPage } from './page-metadata.js';
import { WorkQueue } from './work-queue.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How long what was read stands in for the page, for the next post that carries the address. */
export const LINK_FRESH_MS = 7 * DAY_MS;
/** How long a page that gave nothing is left alone before a new post makes us ask again. */
export const LINK_RETRY_MS = HOUR_MS;
/** A read that has not finished after this was lost (a restart, a full line) and may start over. */
export const LINK_ABANDONED_MS = 2 * MINUTE_MS;
/** Reads that may start and not finish before the row is given up. */
export const LINK_MAX_ATTEMPTS = 3;
/** A smaller picture is an icon or a tracker, not something a card shows across its width. */
export const LINK_PICTURE_MIN = { width: 400, height: 200 } as const;

/** Requests out on the web at once, and how many more wait for a place. */
const READS_AT_ONCE = 3;
const READS_WAITING = 100;
/** Rows the frequent job takes up in one run. */
const RETRY_BATCH = 10;
/** A card that arrives later than this is not pushed: the author has long read the post again. */
const TELL_WINDOW_MS = 10 * MINUTE_MS;
const TELL_POSTS = 20;

type Claimed = { id: string; url: string; status: string; image_key: string | null };
type StoredPicture = { key: string; width: number; height: number };

/**
 * Link cards (ADR 0024). A row of `link_previews` is what one web address shows, shared by
 * every post whose first link it is. `idFor` names the row a text points at while the post is
 * being saved (no network); `settle` reads the page afterwards, detached from the request,
 * through a short line; `retryPending` (frequent job) picks up what a restart lost and
 * `deleteUnused` (daily job) forgets addresses no post carries any more. Without a fetcher
 * (cards switched off) nothing new is read and the rows that exist are still shown.
 */
@Injectable()
export class LinkPreviewsService {
  private readonly logger = new Logger(LinkPreviewsService.name);
  private readonly queue = new WorkQueue(READS_AT_ONCE, READS_WAITING);
  private readonly ownHosts: ReadonlySet<string>;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(LINK_FETCHER) private readonly fetcher: LinkFetcher | null,
    private readonly images: ImageProcessor,
    @Inject(STORAGE) private readonly storage: StorageService,
    private readonly events: EventEmitter2,
    private readonly assets: AssetsService,
    config: ConfigService<Env, true>,
  ) {
    // A link to the app itself would be answered with the app's own page: no card for those.
    const own = [
      config.get('WEB_URL', { infer: true }),
      ...config.get('WEB_ORIGINS', { infer: true }),
    ];
    this.ownHosts = new Set(own.map((origin) => new URL(origin).hostname));
  }

  get enabled(): boolean {
    return this.fetcher !== null;
  }

  /**
   * The row for the first link of `content`, made when the address is new; null when the text
   * has no link a card could be read for. Switched off, only a row that exists is found.
   */
  async idFor(content: string): Promise<string | null> {
    const link = firstLink(content);
    const url = link === null ? null : cardAddress(link, this.ownHosts);
    if (url === null) return null;
    // `ON CONFLICT DO NOTHING`, then a read: two posts with the same new address at the same
    // moment share the row (an upsert is a read and a write, and one of the two would fail).
    if (this.enabled)
      await this.prisma.linkPreview.createMany({ data: [{ url }], skipDuplicates: true });
    const row = await this.prisma.linkPreview.findUnique({ where: { url }, select: { id: true } });
    return row?.id ?? null;
  }

  /**
   * Called once a post that carries the row is saved: reads the page when the row is due (new,
   * stale, or failed a while ago), away from the request. Never throws, never waits.
   */
  settle(previewId: string | null): void {
    if (previewId === null || !this.enabled) return;
    // A full line drops the read; the row stays pending and the frequent job takes it up.
    this.queue.add(async () => {
      await this.read(previewId, new Date());
    });
  }

  /** Everything `settle` started has finished (tests). */
  idle(): Promise<void> {
    return this.queue.idle();
  }

  /**
   * Frequent job: rows whose read never finished (the API restarted under it, or the line was
   * full) are read again, a few per run; one that keeps not finishing is given up as failed,
   * so a page that takes the process down cannot do it every five minutes for ever.
   */
  async retryPending(now: Date): Promise<number> {
    if (!this.enabled) return 0;
    const lost = new Date(now.getTime() - LINK_ABANDONED_MS);
    await this.prisma.linkPreview.updateMany({
      where: {
        status: 'pending',
        attempts: { gte: LINK_MAX_ATTEMPTS },
        checkedAt: { lt: lost },
      },
      data: { status: 'failed', attempts: 0 },
    });
    const rows = await this.prisma.linkPreview.findMany({
      where: {
        status: 'pending',
        attempts: { lt: LINK_MAX_ATTEMPTS },
        OR: [{ checkedAt: { lt: lost } }, { checkedAt: null, createdAt: { lt: lost } }],
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: RETRY_BATCH,
    });
    const read = await Promise.all(rows.map((row) => this.read(row.id, now)));
    return read.filter(Boolean).length;
  }

  /**
   * Daily job: addresses no post carries any more, last looked at before `before`, go with
   * their pictures. Returns the count.
   */
  async deleteUnused(before: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ image_key: string | null }[]>`
      DELETE FROM link_previews l
      WHERE COALESCE(l.checked_at, l.created_at) < ${before}
        AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.link_preview_id = l.id)
      RETURNING l.image_key`;
    await Promise.all(rows.map((row) => this.dropPicture(row.image_key)));
    return rows.length;
  }

  /**
   * One read of one row, if it is due. The claim is a single statement that stamps the time,
   * so two posts with the same new address start one read between them, and a row being read
   * is not due. Returns whether a read was made.
   */
  private async read(previewId: string, now: Date): Promise<boolean> {
    try {
      const [row] = await this.claim(previewId, now);
      if (!row) return false;
      const card = await this.cardOf(new URL(row.url));
      if (card) {
        await this.keep(row, card);
      } else if (row.status === 'ready') {
        // A refresh that gave nothing leaves the card as it was: a page that is down for an
        // hour should not take its card off every post. The claim stamped the time, so it is
        // asked again when it is stale again.
        await this.prisma.linkPreview.update({ where: { id: row.id }, data: { attempts: 0 } });
      } else {
        await this.prisma.linkPreview.update({
          where: { id: row.id },
          data: { status: 'failed', attempts: 0 },
        });
      }
      if (card) await this.tell(row.id, now);
      return true;
    } catch (error) {
      this.logger.error({ err: error, previewId }, 'Could not read a link card');
      return false;
    }
  }

  private claim(previewId: string, now: Date): Promise<Claimed[]> {
    const before = (ms: number) => new Date(now.getTime() - ms);
    return this.prisma.$queryRaw<Claimed[]>`
      UPDATE link_previews l
      SET attempts = l.attempts + 1, checked_at = ${now}, updated_at = ${now}
      WHERE l.id = ${previewId}::uuid AND (
        l.checked_at IS NULL
        OR (l.status = 'pending' AND l.checked_at < ${before(LINK_ABANDONED_MS)})
        OR (l.status = 'failed' AND l.checked_at < ${before(LINK_RETRY_MS)})
        OR (l.status = 'ready' AND l.checked_at < ${before(LINK_FRESH_MS)})
      )
      RETURNING l.id, l.url, l.status::text AS status, l.image_key`;
  }

  /** What the page shows, with its picture already in our storage; null when it shows nothing. */
  private async cardOf(url: URL): Promise<{
    site: string;
    title: string;
    description: string | null;
    picture: StoredPicture | null;
  } | null> {
    const fetcher = this.fetcher;
    if (!fetcher) return null;
    try {
      const page = await fetcher.page(url);
      const found = readPage(page.html);
      if (found.title === null) return null;
      return {
        site: siteOf(page.url),
        title: found.title,
        description: found.description,
        picture: found.image === null ? null : await this.pictureOf(fetcher, found.image, page.url),
      };
    } catch (error) {
      this.note(error, 'page');
      return null;
    }
  }

  /**
   * The page's picture as a file of ours: fetched under the same rules as the page, decoded and
   * re-encoded like an upload (so nothing but pixels is kept), and only when it is big enough
   * to be shown. A card without its picture is still a card, so this never throws.
   */
  private async pictureOf(
    fetcher: LinkFetcher,
    address: string,
    base: URL,
  ): Promise<StoredPicture | null> {
    try {
      if (!URL.canParse(address, base.href)) return null;
      const url = new URL(address, base);
      if (!fetcher.accepts(url)) return null;
      const image = await this.images.process(await fetcher.picture(url), LINK_PICTURE);
      if (image.width < LINK_PICTURE_MIN.width || image.height < LINK_PICTURE_MIN.height)
        return null;
      const key = `${LINK_PICTURE_KIND}/${randomUUID()}.webp`;
      await this.storage.put(key, image.data, image.contentType);
      return { key, width: image.width, height: image.height };
    } catch (error) {
      this.note(error, 'picture');
      return null;
    }
  }

  private async keep(
    row: Claimed,
    card: {
      site: string;
      title: string;
      description: string | null;
      picture: StoredPicture | null;
    },
  ): Promise<void> {
    try {
      await this.prisma.linkPreview.update({
        where: { id: row.id },
        data: {
          status: 'ready',
          attempts: 0,
          site: card.site,
          title: card.title,
          description: card.description,
          imageKey: card.picture?.key ?? null,
          imageWidth: card.picture?.width ?? null,
          imageHeight: card.picture?.height ?? null,
        },
      });
    } catch (error) {
      // A file no row names would stay for ever.
      await this.dropPicture(card.picture?.key ?? null);
      throw error;
    }
    // New content, new key: the picture the row had is nobody's now.
    await this.dropPicture(row.image_key);
  }

  /** The authors of the posts that were just saved with this address get the card in their tabs. */
  private async tell(previewId: string, now: Date): Promise<void> {
    const preview = await this.prisma.linkPreview.findUnique({
      where: { id: previewId },
      select: linkCardSelect,
    });
    const link = toLinkCard(preview, this.assets.base);
    if (!link) return;
    const posts = await this.prisma.post.findMany({
      where: {
        linkPreviewId: previewId,
        updatedAt: { gte: new Date(now.getTime() - TELL_WINDOW_MS) },
      },
      select: { id: true, authorId: true },
      orderBy: { updatedAt: 'desc' },
      take: TELL_POSTS,
    });
    await Promise.all(
      posts.map((post) =>
        this.events.emitAsync(
          PostLinkResolvedEvent.EVENT,
          new PostLinkResolvedEvent(post.id, post.authorId, link),
        ),
      ),
    );
  }

  private async dropPicture(key: string | null): Promise<void> {
    if (key === null) return;
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn({ err: error, key }, 'Could not delete the picture of a link card');
    }
  }

  /** A page that cannot be read is ordinary; only the reason is worth a line, and only for debugging. */
  private note(error: unknown, what: 'page' | 'picture'): void {
    const reason = error instanceof LinkFetchError ? error.reason : 'unreadable';
    this.logger.debug({ what, reason }, 'A link gave no card');
  }
}
