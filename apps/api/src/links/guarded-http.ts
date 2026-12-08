import { Resolver } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { isFetchableUrl } from './link-url.js';
import { isPublicAddress } from './public-address.js';

export type ResolvedAddress = { address: string; family: number };

/**
 * Where the client may go. The API runs with `PUBLIC_NETWORK`; the fields exist so a test can
 * stand a server up on its own machine, never to be configured.
 */
export type NetworkPolicy = {
  /** Whether an address may be asked for at all, judged from its text. */
  accepts(url: URL): boolean;
  /** Every address a name has. */
  resolve(hostname: string): Promise<ResolvedAddress[]>;
  /** Whether a connection to this IP address may be made. */
  allows(address: string): boolean;
};

/** What a lookup of one family found; a family without an answer has none. */
const answered = (result: PromiseSettledResult<string[]>, family: number): ResolvedAddress[] =>
  result.status === 'fulfilled' ? result.value.map((address) => ({ address, family })) : [];

/**
 * Every address of a name, asked of the name servers directly. Not `dns.lookup`: that one waits
 * in the small thread pool the rest of the process shares (files, password hashing), and a
 * name whose servers never answer would hold a thread of it for as long as the system likes.
 * Here a lookup is a socket with a time limit of its own. IPv4 first: the route every box has.
 */
async function resolvePublicName(hostname: string): Promise<ResolvedAddress[]> {
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  const [v4, v6] = await Promise.allSettled([
    resolver.resolve4(hostname),
    resolver.resolve6(hostname),
  ]);
  const found = [...answered(v4, 4), ...answered(v6, 6)];
  if (found.length === 0) throw new Error(`No address for ${hostname}`);
  return found;
}

export const PUBLIC_NETWORK: NetworkPolicy = {
  accepts: isFetchableUrl,
  resolve: resolvePublicName,
  allows: isPublicAddress,
};

export type FetchReason =
  'blocked' | 'redirects' | 'status' | 'type' | 'size' | 'timeout' | 'network';

/** Why a fetch gave nothing; the reason is all that is logged. */
export class LinkFetchError extends Error {
  constructor(
    readonly reason: FetchReason,
    detail?: string,
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'LinkFetchError';
  }
}

export type FetchLimits = {
  accept: string;
  /** Whether the answer's `Content-Type` is one we read. */
  types(contentType: string): boolean;
  /** Of the body as sent after decompression. */
  maxBytes: number;
  /** `truncate` keeps the first `maxBytes` (a page's head is at its top); `fail` refuses the lot. */
  overflow: 'truncate' | 'fail';
  /** For the whole exchange, redirects included. */
  timeoutMs: number;
};

export type Fetched = { url: URL; contentType: string; body: Buffer };

const MAX_REDIRECTS = 4;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

type Hop = { redirect: URL } | { contentType: string; body: Buffer };

/**
 * The one way the API reads something from an address a member chose (ADR 0024). A plain GET
 * with nothing of ours in it (no cookies, no referrer), that
 *
 * - asks only for addresses the policy accepts, and checks each redirect the same way, never
 *   letting the HTTP library follow one by itself;
 * - connects only to addresses the policy allows: the check sits in the socket's own name
 *   lookup, so the address that was checked is the address that is dialled (a name that
 *   answers "public" to a check and "127.0.0.1" to the connection gains nothing), a name with
 *   one address out of bounds is refused whole, and the peer is looked at once more when the
 *   socket is up;
 * - stops at a size and at a time, both counted over what actually arrives.
 */
export class GuardedHttp {
  constructor(
    private readonly userAgent: string,
    private readonly policy: NetworkPolicy = PUBLIC_NETWORK,
  ) {}

  async get(target: URL, limits: FetchLimits): Promise<Fetched> {
    const signal = AbortSignal.timeout(limits.timeoutMs);
    let url = target;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
      if (!this.policy.accepts(url)) throw new LinkFetchError('blocked', 'address');
      // oxlint-disable-next-line no-await-in-loop -- a redirect is followed after its answer
      const hop = await this.hop(url, limits, signal);
      if (!('redirect' in hop)) return { url, ...hop };
      url = hop.redirect;
    }
    throw new LinkFetchError('redirects');
  }

  /** The name lookup of every socket: all of a name's addresses, each one allowed, or none. */
  private readonly lookup: LookupFunction = (hostname, options, callback) => {
    const asked = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : options.family;
    const answer = async (): Promise<void> => {
      let found: ResolvedAddress[];
      try {
        found = await this.policy.resolve(hostname);
      } catch {
        callback(new LinkFetchError('network', 'name not found'), '');
        return;
      }
      const wanted = found.filter(({ family }) => !asked || asked === family);
      const first = wanted[0];
      if (!first || found.some(({ address }) => !this.policy.allows(address))) {
        callback(new LinkFetchError('blocked', 'resolved address'), '');
      } else if (options.all) {
        callback(null, wanted);
      } else {
        callback(null, first.address, first.family);
      }
    };
    // Whatever the socket does with the answer is its own affair; nothing may escape from here.
    answer().catch(() => undefined);
  };

  private hop(url: URL, limits: FetchLimits, signal: AbortSignal): Promise<Hop> {
    return new Promise<Hop>((resolve, reject) => {
      const fail = (error: unknown) => reject(toFetchError(error, signal));
      const request = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'GET',
        // A connection of its own every time: nothing is reused across hosts or checks.
        agent: false,
        signal,
        lookup: this.lookup,
        headers: {
          'user-agent': this.userAgent,
          accept: limits.accept,
          'accept-encoding': 'gzip, deflate, br',
        },
      });
      const peerAllowed = (address: string | undefined) => {
        if (address === undefined || this.policy.allows(address)) return true;
        request.destroy(new LinkFetchError('blocked', 'peer'));
        return false;
      };
      request.on('socket', (socket) => {
        socket.once('connect', () => peerAllowed(socket.remoteAddress));
      });
      request.on('error', fail);
      request.on('response', (response) => {
        if (!peerAllowed(response.socket.remoteAddress)) return;
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (REDIRECTS.has(status) && location) {
          response.destroy();
          if (!URL.canParse(location, url.href)) return fail(new LinkFetchError('redirects'));
          return resolve({ redirect: new URL(location, url) });
        }
        if (status !== 200) {
          response.destroy();
          return fail(new LinkFetchError('status', String(status)));
        }
        const contentType = response.headers['content-type'] ?? '';
        if (!limits.types(contentType)) {
          response.destroy();
          return fail(new LinkFetchError('type', contentType.slice(0, 60)));
        }
        const body = decoded(response);
        if (!body) {
          response.destroy();
          return fail(new LinkFetchError('type', 'encoding'));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;
        const finish = (outcome: () => void) => {
          if (settled) return;
          settled = true;
          outcome();
          // Whatever is still on its way is not wanted.
          response.destroy();
          body.destroy();
        };
        const done = () =>
          finish(() => resolve({ contentType, body: Buffer.concat(chunks, size) }));
        body.on('data', (chunk: Buffer) => {
          const room = limits.maxBytes - size;
          if (chunk.length <= room) {
            chunks.push(chunk);
            size += chunk.length;
          } else if (limits.overflow === 'fail') {
            finish(() => fail(new LinkFetchError('size')));
          } else {
            chunks.push(chunk.subarray(0, room));
            size += room;
            done();
          }
        });
        body.on('end', done);
        // A cut or broken stream after the part we kept is no failure; before it, it is.
        body.on('error', (error) => finish(() => fail(error)));
        response.on('error', (error) => finish(() => fail(error)));
      });
      request.end();
    });
  }
}

/** The body as the page wrote it: servers compress even when told they need not. */
function decoded(response: http.IncomingMessage): Readable | null {
  const encoding = (response.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  if (encoding === '' || encoding === 'identity') return response;
  if (encoding === 'gzip' || encoding === 'x-gzip') return response.pipe(zlib.createGunzip());
  if (encoding === 'deflate') return response.pipe(zlib.createInflate());
  if (encoding === 'br') return response.pipe(zlib.createBrotliDecompress());
  return null;
}

function toFetchError(error: unknown, signal: AbortSignal): LinkFetchError {
  if (error instanceof LinkFetchError) return error;
  if (signal.aborted) return new LinkFetchError('timeout');
  return new LinkFetchError('network', error instanceof Error ? error.message.slice(0, 120) : '');
}
