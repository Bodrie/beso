import { cardAddress, isFetchableUrl, siteOf } from './link-url.js';

const OWN = new Set(['beso.example.org']);

describe('isFetchableUrl', () => {
  it.each([
    'https://example.com/',
    'http://example.com/a/b?c=d',
    'https://sub.domain.example.co.uk/path',
    'https://xn--e1afmkfd.xn--p1ai/',
    // The default port, spelled out, is no port.
    'https://example.com:443/',
    'http://example.com:80/',
  ])('accepts %s', (address) => {
    expect(isFetchableUrl(new URL(address))).toBe(true);
  });

  it.each([
    // Not the web.
    'ftp://example.com/file',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<title>x</title>',
    // Someone's credentials, some other port.
    'https://user:secret@example.com/',
    'https://user@example.com/',
    'http://example.com:8080/',
    'https://example.com:22/',
    'http://example.com:443/',
    // An address instead of a name, in every spelling `URL` understands.
    'http://127.0.0.1/',
    'http://93.184.216.34/',
    'http://2130706433/',
    'http://0x7f.0.0.1/',
    'http://0177.0.0.1/',
    'http://127.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[2606:2800:220:1:248:1893:25c8:1946]/',
    // Names that stay inside a machine or a private network.
    'http://localhost/',
    'http://postgres/',
    'http://api/health',
    'http://db.localhost/',
    'http://printer.local/',
    'http://service.internal/',
    'http://router.lan/',
    'http://nas.home.arpa/',
    'http://hidden.onion/',
    'http://example.com./',
  ])('refuses %s', (address) => {
    expect(isFetchableUrl(new URL(address))).toBe(false);
  });

  it('refuses an address longer than any page needs', () => {
    expect(isFetchableUrl(new URL(`https://example.com/${'a'.repeat(2000)}`))).toBe(false);
  });
});

describe('cardAddress', () => {
  it('is the address without its fragment', () => {
    expect(cardAddress('https://Example.com/Read?x=1#part-2', OWN)).toBe(
      'https://example.com/Read?x=1',
    );
    expect(cardAddress('https://example.com', OWN)).toBe('https://example.com/');
  });

  it('is null for what no card is read for', () => {
    expect(cardAddress('http://localhost:5173/p/1', OWN)).toBeNull();
    expect(cardAddress('http://192.168.1.1/admin', OWN)).toBeNull();
    expect(cardAddress('https://', OWN)).toBeNull();
    // A link into the app itself would be answered with the app.
    expect(cardAddress('https://beso.example.org/p/123', OWN)).toBeNull();
  });
});

describe('siteOf', () => {
  it('names the host without www', () => {
    expect(siteOf(new URL('https://www.example.com/a'))).toBe('example.com');
    expect(siteOf(new URL('https://news.example.com/a'))).toBe('news.example.com');
  });
});
