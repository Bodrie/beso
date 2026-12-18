import { TextDecoder } from 'node:util';
import { LINK_DESCRIPTION_MAX_LENGTH, LINK_TITLE_MAX_LENGTH } from '@beso/shared';
import { Parser } from 'htmlparser2';

export type PageMetadata = {
  title: string | null;
  description: string | null;
  /** As the page wrote it: possibly relative, not yet judged. */
  image: string | null;
};

/** In the order they are preferred: what the page says for cards first, its own words last. */
const TITLE_KEYS = ['og:title', 'twitter:title'];
const DESCRIPTION_KEYS = ['og:description', 'twitter:description', 'description'];
const IMAGE_KEYS = [
  'og:image',
  'og:image:url',
  'og:image:secure_url',
  'twitter:image',
  'twitter:image:src',
];
const WANTED = new Set([...TITLE_KEYS, ...DESCRIPTION_KEYS, ...IMAGE_KEYS]);

/** How far into a page a `<meta charset>` is looked for (the standard asks for the first 1024). */
const CHARSET_SCAN_BYTES = 4096;
/**
 * `charset=`, then the name, perhaps quoted with spaces inside the quote. The spaces after a quote
 * are matched only after one: `\s*["']?\s*` let a long run of spaces be split between the two in
 * quadratically many ways before failing, and the linked site writes both the header and the
 * page (audit 2026-12-18).
 */
const META_CHARSET = /<meta[^>]{0,200}?charset\s*=\s*(?:["']\s*)?([\w-]{1,40})/i;
const HEADER_CHARSET = /charset\s*=\s*(?:["']\s*)?([\w-]{1,40})/i;

/**
 * Control characters, and the invisible ones that turn text around or hide in it (the
 * directional marks and overrides, the zero-width space): a title must not be able to reorder
 * the line it is shown on. The joiners that scripts and emoji need stay.
 */
const UNSHOWABLE = /[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu;

/** One line of text as a card shows it, cut at a word where it can be; null when nothing is left. */
export function cleanText(value: string | undefined, maxLength: number): string | null {
  const text = (value ?? '')
    .replace(/\s+/g, ' ')
    .replace(UNSHOWABLE, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  if (text === '') return null;
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > maxLength / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function decoderFor(label: string | undefined): TextDecoder | null {
  if (!label) return null;
  try {
    return new TextDecoder(label);
  } catch {
    // A charset nobody knows: the page is read as UTF-8 like one that names none.
    return null;
  }
}

/**
 * The page as text: by the charset of the `Content-Type` header, else the one a `<meta>` near
 * the top names, else UTF-8. Bytes that do not fit become U+FFFD; nothing here throws.
 */
export function decodePage(body: Buffer, contentType: string): string {
  const fromHeader = decoderFor(HEADER_CHARSET.exec(contentType)?.[1]);
  if (fromHeader) return fromHeader.decode(body);
  const top = body.subarray(0, CHARSET_SCAN_BYTES).toString('latin1');
  return (decoderFor(META_CHARSET.exec(top)?.[1]) ?? new TextDecoder()).decode(body);
}

/**
 * What a page says about itself for a card: Open Graph first, then the Twitter names, then its
 * own `<title>` and description. `<meta>` is read wherever it stands (pages put them in the
 * body too); `<title>` only in the head, because a drawing further down has titles of its own.
 * The tokenizer never builds a tree and never runs anything.
 */
export function readPage(html: string): PageMetadata {
  const meta = new Map<string, string>();
  let title = '';
  let inTitle = false;
  let headOver = false;
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === 'meta') {
        const key = (attributes.property ?? attributes.name ?? '').trim().toLowerCase();
        const value = attributes.content?.trim();
        if (value && WANTED.has(key) && !meta.has(key)) meta.set(key, value);
      } else if (name === 'title') {
        inTitle = !headOver && title === '';
      } else if (name === 'body') {
        headOver = true;
      }
    },
    ontext(text) {
      if (inTitle) title += text;
    },
    onclosetag(name) {
      if (name === 'title') inTitle = false;
      else if (name === 'head') headOver = true;
    },
  });
  parser.write(html);
  parser.end();

  const first = (keys: readonly string[]) => keys.map((key) => meta.get(key)).find(Boolean);
  return {
    title:
      cleanText(first(TITLE_KEYS), LINK_TITLE_MAX_LENGTH) ??
      cleanText(title, LINK_TITLE_MAX_LENGTH),
    description: cleanText(first(DESCRIPTION_KEYS), LINK_DESCRIPTION_MAX_LENGTH),
    image: first(IMAGE_KEYS) ?? null,
  };
}
