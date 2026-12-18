import { cleanText, decodePage, readPage } from './page-metadata.js';

const page = (head: string, body = '') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe('readPage', () => {
  it('prefers what the page says for cards', () => {
    expect(
      readPage(
        page(`
          <title>Plain title | Site</title>
          <meta name="description" content="Plain description">
          <meta property="og:title" content="Card title">
          <meta property="og:description" content="Card description">
          <meta property="og:image" content="/pictures/card.jpg">
          <meta name="twitter:title" content="Twitter title">
        `),
      ),
    ).toEqual({
      title: 'Card title',
      description: 'Card description',
      image: '/pictures/card.jpg',
    });
  });

  it('falls back to the Twitter names, then to the page’s own words', () => {
    expect(
      readPage(
        page(`
          <title>Plain title</title>
          <meta name="twitter:description" content="From Twitter">
          <meta name="twitter:image:src" content="https://cdn.example.com/t.png">
        `),
      ),
    ).toEqual({
      title: 'Plain title',
      description: 'From Twitter',
      image: 'https://cdn.example.com/t.png',
    });
    expect(readPage(page('<title>Only a title</title>'))).toEqual({
      title: 'Only a title',
      description: null,
      image: null,
    });
  });

  it('decodes entities, folds whitespace and takes the first of a kind', () => {
    const found = readPage(
      page(`
        <meta property="og:title" content="Fish &amp; Chips &#8211; &quot;best&quot;">
        <meta property="og:title" content="Second">
        <meta property="og:description" content="  two
            lines   ">
      `),
    );
    expect(found.title).toBe('Fish & Chips – "best"');
    expect(found.description).toBe('two lines');
  });

  it('reads <meta> in the body too, but a <title> only in the head', () => {
    const found = readPage(
      page('', `<svg><title>Close</title></svg><meta property="og:description" content="Late">`),
    );
    expect(found).toEqual({ title: null, description: 'Late', image: null });
  });

  it('never runs or keeps markup, whatever the page tries', () => {
    const found = readPage(
      page(`
        <title>Hello <script>alert(1)</script> world</title>
        <meta property="og:description" content="<img src=x onerror=alert(1)>">
      `),
    );
    // Text is text: the card shows it as written and React escapes it.
    expect(found.title).toBe('Hello <script>alert(1)</script> world');
    expect(found.description).toBe('<img src=x onerror=alert(1)>');
  });

  it('has nothing for a page that says nothing, or is no page at all', () => {
    const nothing = { title: null, description: null, image: null };
    expect(readPage('')).toEqual(nothing);
    expect(readPage('<<<>>> not html & never was')).toEqual(nothing);
    expect(readPage(page('<title>   </title><meta property="og:title" content="">'))).toEqual(
      nothing,
    );
  });

  it('cuts what is too long for a card', () => {
    const found = readPage(
      page(`<title>${'word '.repeat(100)}</title>
        <meta name="description" content="${'x'.repeat(1000)}">`),
    );
    expect(found.title?.length).toBeLessThanOrEqual(200);
    expect(found.title?.endsWith('word…')).toBe(true);
    expect(found.description).toHaveLength(300);
  });
});

describe('cleanText', () => {
  it('drops what could reorder or hide text, and keeps what scripts and emoji need', () => {
    // A right-to-left override is how "gnp.exe" is made to read "exe.png".
    expect(cleanText('safe‮gnp.exe', 100)).toBe('safegnp.exe');
    expect(cleanText('a​b\u0000c\u0007', 100)).toBe('abc');
    expect(cleanText('👨‍👩‍👧 family', 100)).toBe('👨‍👩‍👧 family');
  });

  it('is null when nothing is left', () => {
    expect(cleanText(undefined, 10)).toBeNull();
    expect(cleanText(' \n\t​ ', 10)).toBeNull();
  });
});

describe('decodePage', () => {
  const cyrillic = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]); // "Привет" in windows-1251

  it('reads the charset from the header', () => {
    expect(decodePage(cyrillic, 'text/html; charset=windows-1251')).toBe('Привет');
    expect(decodePage(Buffer.from('Здравей'), 'text/html; charset="UTF-8"')).toBe('Здравей');
  });

  it('reads it from a <meta> near the top when the header names none', () => {
    const html = (meta: string) =>
      Buffer.concat([Buffer.from(`<html><head>${meta}<title>`), cyrillic, Buffer.from('</title>')]);
    expect(decodePage(html('<meta charset="windows-1251">'), 'text/html')).toContain('Привет');
    expect(
      decodePage(
        html('<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">'),
        'text/html',
      ),
    ).toContain('Привет');
  });

  it('reads a quoted charset with spaces inside the quote, and gives up on spaces at once', () => {
    expect(decodePage(cyrillic, 'text/html; charset=" windows-1251"')).toBe('Привет');
    // Audit 2026-12-18: two `\s*` around an optional quote split a run of spaces in
    // quadratically many ways before failing; the header is the linked site's to write.
    const spaces = `text/html; charset=${' '.repeat(32_000)}!`;
    const started = performance.now();
    expect(decodePage(Buffer.from('Здравей'), spaces)).toBe('Здравей');
    expect(
      decodePage(Buffer.from(`<meta charset=${' '.repeat(4000)}!>Здравей`), 'text/html'),
    ).toContain('Здравей');
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('falls back to UTF-8, for an unknown charset too, and never throws', () => {
    expect(decodePage(Buffer.from('Здравей'), 'text/html')).toBe('Здравей');
    expect(decodePage(Buffer.from('Здравей'), 'text/html; charset=klingon-8')).toBe('Здравей');
    expect(decodePage(Buffer.from([0xff, 0xfe, 0xfd]), 'text/html')).toBe('���');
  });
});
