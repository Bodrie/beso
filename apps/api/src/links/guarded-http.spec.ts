import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import {
  type FetchLimits,
  GuardedHttp,
  LinkFetchError,
  type NetworkPolicy,
  type ResolvedAddress,
} from './guarded-http.js';
import { isPublicAddress } from './public-address.js';

/**
 * The client against a real server on this machine. The policy below is the test's own: names
 * under `.test` only, with this machine's loopback standing in for "a public address"; every
 * other address is judged by the real rule.
 */
const NAMES: Record<string, ResolvedAddress[]> = {
  'site.test': [{ address: '127.0.0.1', family: 4 }],
  'inner.test': [{ address: '10.1.2.3', family: 4 }],
  'mixed.test': [
    { address: '127.0.0.1', family: 4 },
    { address: '192.168.0.9', family: 4 },
  ],
  'metadata.test': [{ address: '169.254.169.254', family: 4 }],
};

const HTML: FetchLimits = {
  accept: 'text/html',
  types: (contentType) => contentType.startsWith('text/html'),
  maxBytes: 64 * 1024,
  overflow: 'truncate',
  timeoutMs: 2000,
};

describe('GuardedHttp', () => {
  let server: http.Server;
  let port: number;
  let seen: http.IncomingMessage[];
  let resolved: string[];
  let client: GuardedHttp;

  const at = (path: string, host = 'site.test') => new URL(`http://${host}:${port}${path}`);
  const reasonOf = async (work: Promise<unknown>) => {
    const error: unknown = await work.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(LinkFetchError);
    return error instanceof LinkFetchError ? error.reason : null;
  };

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      seen.push(request);
      const path = request.url ?? '/';
      const html = (body: string | Buffer, headers: http.OutgoingHttpHeaders = {}) => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
        response.end(body);
      };
      const redirect = (location: string) => {
        response.writeHead(302, { location });
        response.end();
      };
      if (path === '/page') html('<title>Hello</title>');
      else if (path === '/moved') redirect('/page');
      else if (path === '/loop') redirect('/loop');
      else if (path === '/to-metadata') redirect('http://169.254.169.254/latest/meta-data/');
      else if (path === '/to-inner') redirect(`http://inner.test:${port}/admin`);
      else if (path === '/to-file') redirect('file:///etc/passwd');
      else if (path === '/missing') response.writeHead(404).end('nope');
      else if (path === '/json')
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      else if (path === '/big') html('x'.repeat(200 * 1024));
      else if (path === '/gzip')
        html(zlib.gzipSync('<title>Zipped</title>'), { 'content-encoding': 'gzip' });
      else if (path === '/bomb')
        // Fifty megabytes of nothing in fifty kilobytes.
        html(zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024)), { 'content-encoding': 'gzip' });
      else if (path === '/odd') html('whatever', { 'content-encoding': 'compress' });
      else if (path === '/stall') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.write('<title>Wait for it');
      } else response.writeHead(500).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    seen = [];
    resolved = [];
    const policy: NetworkPolicy = {
      accepts: (url) => url.protocol === 'http:' && url.hostname.endsWith('.test'),
      resolve: (hostname) => {
        resolved.push(hostname);
        const found = NAMES[hostname];
        return found ? Promise.resolve(found) : Promise.reject(new Error('ENOTFOUND'));
      },
      allows: (address) => address === '127.0.0.1' || isPublicAddress(address),
    };
    client = new GuardedHttp('TestBot/1.0', policy);
  });

  it('reads a page, as nobody: our name, no cookies, no referrer', async () => {
    const fetched = await client.get(at('/page'), HTML);

    expect(fetched.body.toString()).toBe('<title>Hello</title>');
    expect(fetched.contentType).toBe('text/html; charset=utf-8');
    expect(fetched.url.href).toBe(at('/page').href);
    const headers = seen[0]?.headers ?? {};
    expect(headers['user-agent']).toBe('TestBot/1.0');
    expect(headers.accept).toBe('text/html');
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
  });

  it('follows a redirect itself and answers where it ended', async () => {
    const fetched = await client.get(at('/moved'), HTML);

    expect(fetched.url.pathname).toBe('/page');
    expect(seen.map((request) => request.url)).toEqual(['/moved', '/page']);
    // One name lookup per connection: the address that was checked is the one dialled.
    expect(resolved).toEqual(['site.test', 'site.test']);
  });

  it('gives up on a chain of redirects', async () => {
    expect(await reasonOf(client.get(at('/loop'), HTML))).toBe('redirects');
    expect(seen).toHaveLength(5);
  });

  it('refuses an address it may not ask for, before any lookup', async () => {
    expect(await reasonOf(client.get(new URL('http://127.0.0.1/'), HTML))).toBe('blocked');
    expect(await reasonOf(client.get(new URL(`https://site.test:${port}/`), HTML))).toBe('blocked');
    expect(resolved).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('refuses a name that resolves to a private address', async () => {
    expect(await reasonOf(client.get(at('/page', 'inner.test'), HTML))).toBe('blocked');
    expect(await reasonOf(client.get(at('/page', 'metadata.test'), HTML))).toBe('blocked');
    expect(seen).toEqual([]);
  });

  it('refuses a name with one private address among its addresses', async () => {
    // Otherwise the name could answer "public" until it is believed, then "private".
    expect(await reasonOf(client.get(at('/page', 'mixed.test'), HTML))).toBe('blocked');
    expect(seen).toEqual([]);
  });

  it('checks a redirect like the first address: no way inside through a public page', async () => {
    expect(await reasonOf(client.get(at('/to-metadata'), HTML))).toBe('blocked');
    expect(await reasonOf(client.get(at('/to-inner'), HTML))).toBe('blocked');
    expect(await reasonOf(client.get(at('/to-file'), HTML))).toBe('blocked');
    // Only the three public pages were ever asked.
    expect(seen.map((request) => request.url)).toEqual(['/to-metadata', '/to-inner', '/to-file']);
  });

  it('refuses a name nobody knows', async () => {
    expect(await reasonOf(client.get(at('/page', 'nowhere.test'), HTML))).toBe('network');
  });

  it('refuses what is not a page: another status, another type, an odd encoding', async () => {
    expect(await reasonOf(client.get(at('/missing'), HTML))).toBe('status');
    expect(await reasonOf(client.get(at('/json'), HTML))).toBe('type');
    expect(await reasonOf(client.get(at('/odd'), HTML))).toBe('type');
  });

  it('keeps the top of a page that is too long, or refuses it, as asked', async () => {
    const top = await client.get(at('/big'), HTML);
    expect(top.body).toHaveLength(HTML.maxBytes);

    expect(await reasonOf(client.get(at('/big'), { ...HTML, overflow: 'fail' }))).toBe('size');
  });

  it('unpacks a compressed page, counting what comes out', async () => {
    const zipped = await client.get(at('/gzip'), HTML);
    expect(zipped.body.toString()).toBe('<title>Zipped</title>');

    const bomb = await client.get(at('/bomb'), HTML);
    expect(bomb.body).toHaveLength(HTML.maxBytes);
    expect(await reasonOf(client.get(at('/bomb'), { ...HTML, overflow: 'fail' }))).toBe('size');
  });

  it('stops waiting for a page that never ends', async () => {
    const started = Date.now();
    expect(await reasonOf(client.get(at('/stall'), { ...HTML, timeoutMs: 300 }))).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
