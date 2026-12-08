import { isIP } from 'node:net';

/** Longer than any address worth a card; also bounds what a page's `og:image` may make us ask for. */
export const LINK_URL_MAX_LENGTH = 2000;

/** Names that stay inside a machine or a private network, whatever a resolver answers for them. */
const PRIVATE_SUFFIXES = [
  'localhost',
  'local',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'home.arpa',
  'test',
  'invalid',
  'example',
  'onion',
  'alt',
];

/**
 * Whether the API may ask for this address at all, judged from its text alone (ADR 0024); the
 * address the name resolves to is checked separately, when the connection is made
 * (`GuardedHttp`). Web addresses of named public hosts on the default ports only:
 *
 * - no credentials in the address, no port (a page on `:8080` gets no card, and nothing here
 *   can be made to knock on a port of somebody's machine),
 * - no IP address in place of a name, in any spelling (`URL` has already turned `0x7f.1` and
 *   `2130706433` into `127.0.0.1` by the time `hostname` is read),
 * - a name with a dot that is not one of the private suffixes.
 */
export function isFetchableUrl(url: URL): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.href.length > LINK_URL_MAX_LENGTH) return false;
  if (url.username !== '' || url.password !== '' || url.port !== '') return false;
  const host = url.hostname;
  if (host.startsWith('[') || isIP(host) !== 0) return false;
  if (!host.includes('.') || host.endsWith('.')) return false;
  return !PRIVATE_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * A link as a post carries it → the address its card is kept under (without the fragment, which
 * never reaches a server), or null when no card is read for it: not a public web address, or
 * one of our own (`ownHosts`), whose page is the app itself and says nothing about the link.
 */
export function cardAddress(raw: string, ownHosts: ReadonlySet<string>): string | null {
  if (raw.length > LINK_URL_MAX_LENGTH || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  url.hash = '';
  if (!isFetchableUrl(url) || ownHosts.has(url.hostname)) return null;
  return url.href;
}

/** The host as a card names it: `www.` says nothing. */
export function siteOf(url: URL): string {
  return url.hostname.replace(/^www\./, '');
}
