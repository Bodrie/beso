import { GuardedHttp, type NetworkPolicy, PUBLIC_NETWORK } from './guarded-http.js';
import { decodePage } from './page-metadata.js';

export const LINK_FETCHER = Symbol('LINK_FETCHER');

export type FetchedPage = {
  /** Where the page was read from in the end, redirects followed. */
  url: URL;
  html: string;
};

/**
 * Reads what a card needs from the web (ADR 0024). The real one is `HttpLinkFetcher`; the
 * provider is null where cards are switched off, and integration tests put a fake in its place,
 * so no test ever leaves the machine.
 */
export interface LinkFetcher {
  /** The page at a public address, as text. Throws when it may not or cannot be read. */
  page(url: URL): Promise<FetchedPage>;
  /** A picture a page named, as its bytes. */
  picture(url: URL): Promise<Buffer>;
  /** Whether `url` is an address this fetcher would ask for (a page's picture is judged with it). */
  accepts(url: URL): boolean;
}

/** A page's head is at its top: what lies past this is not read. */
export const PAGE_MAX_BYTES = 1024 * 1024;
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 8000;
const PICTURE_TIMEOUT_MS = 10_000;

const isHtml = (contentType: string) =>
  /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(contentType);
const isImage = (contentType: string) => /^\s*image\//i.test(contentType);

export class HttpLinkFetcher implements LinkFetcher {
  private readonly http: GuardedHttp;

  constructor(
    userAgent: string,
    private readonly policy: NetworkPolicy = PUBLIC_NETWORK,
  ) {
    this.http = new GuardedHttp(userAgent, policy);
  }

  accepts(url: URL): boolean {
    return this.policy.accepts(url);
  }

  async page(url: URL): Promise<FetchedPage> {
    const fetched = await this.http.get(url, {
      accept: 'text/html,application/xhtml+xml;q=0.9',
      types: isHtml,
      maxBytes: PAGE_MAX_BYTES,
      overflow: 'truncate',
      timeoutMs: PAGE_TIMEOUT_MS,
    });
    return { url: fetched.url, html: decodePage(fetched.body, fetched.contentType) };
  }

  async picture(url: URL): Promise<Buffer> {
    const fetched = await this.http.get(url, {
      accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif',
      types: isImage,
      maxBytes: PICTURE_MAX_BYTES,
      overflow: 'fail',
      timeoutMs: PICTURE_TIMEOUT_MS,
    });
    return fetched.body;
  }
}
