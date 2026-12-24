import * as z from 'zod/mini';
import { tooLong } from './messages.js';
import { paginatedSchema } from './pagination.js';

/**
 * Entities inside free text (posts, comments, messages): @mentions, #hashtags and
 * http(s) links. One parser for the API (which stores the entities) and the web (which
 * renders them), so both agree on what counts as a mention or a tag.
 *
 * - A mention is `@` + a username (3–30 of `[A-Za-z0-9_]`, compared lower-case).
 * - A hashtag is `#` + Unicode letters/digits/underscores, at least one letter, at most
 *   `HASHTAG_MAX_LENGTH`; stored lower-case, displayed as written.
 * - Both must start the text or follow a character that cannot be part of a word, so
 *   `mail@example.com` and `C#` are plain text.
 * - A link starts with `http://` or `https://`; trailing punctuation stays outside it.
 */
export const HASHTAG_MAX_LENGTH = 50;
const MENTION_MIN_LENGTH = 3;
const MENTION_MAX_LENGTH = 30;

export type TextToken =
  | { type: 'text'; raw: string; value: string }
  /** `value` is the lower-cased username, `raw` the text as written (`@Alice`). */
  | { type: 'mention'; raw: string; value: string }
  /** `value` is the lower-cased tag, `raw` the text as written (`#Weekend`). */
  | { type: 'hashtag'; raw: string; value: string }
  | { type: 'url'; raw: string; value: string };

const ENTITY_PATTERN = /(https?:\/\/[^\s<>"']+)|([@#])([\p{L}\p{N}_]+)/gu;
const WORD_CHAR = /[\p{L}\p{N}_@#]/u;
const MENTION_HANDLE = /^[A-Za-z0-9_]+$/;
const HAS_LETTER = /\p{L}/u;
const TRAILING_PUNCTUATION = /[.,;:!?'"]+$/;

function atWordBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text.at(index - 1);
  return previous === undefined || !WORD_CHAR.test(previous);
}

/** Trailing punctuation is almost never part of a pasted link; a closing bracket only when one was opened. */
function trimUrl(raw: string): string {
  let url = raw.replace(TRAILING_PUNCTUATION, '');
  while (url.endsWith(')') && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
    url = url.slice(0, -1);
  }
  return url;
}

/** Splits `text` into plain runs and entities, in order; concatenating `raw` gives `text` back. */
export function tokenize(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  let cursor = 0;
  const pushText = (end: number) => {
    if (end > cursor) {
      const raw = text.slice(cursor, end);
      const last = tokens.at(-1);
      if (last?.type === 'text') {
        last.raw += raw;
        last.value += raw;
      } else {
        tokens.push({ type: 'text', raw, value: raw });
      }
    }
  };

  for (const match of text.matchAll(ENTITY_PATTERN)) {
    const [whole, url, sigil, body] = match;
    const start = match.index;
    if (url !== undefined) {
      const trimmed = trimUrl(url);
      pushText(start);
      tokens.push({ type: 'url', raw: trimmed, value: trimmed });
      cursor = start + trimmed.length;
      continue;
    }
    if (sigil === undefined || body === undefined || !atWordBoundary(text, start)) continue;
    if (sigil === '@') {
      if (
        body.length < MENTION_MIN_LENGTH ||
        body.length > MENTION_MAX_LENGTH ||
        !MENTION_HANDLE.test(body)
      ) {
        continue;
      }
      pushText(start);
      tokens.push({ type: 'mention', raw: whole, value: body.toLowerCase() });
    } else {
      if (body.length > HASHTAG_MAX_LENGTH || !HAS_LETTER.test(body)) continue;
      pushText(start);
      tokens.push({ type: 'hashtag', raw: whole, value: body.toLowerCase() });
    }
    cursor = start + whole.length;
  }
  pushText(text.length);
  return tokens;
}

export type TextEntities = { mentions: string[]; hashtags: string[] };

/** The distinct usernames and tags in `text`, lower-cased, in order of first appearance. */
export function extractEntities(text: string): TextEntities {
  const mentions = new Set<string>();
  const hashtags = new Set<string>();
  for (const token of tokenize(text)) {
    if (token.type === 'mention') mentions.add(token.value);
    else if (token.type === 'hashtag') hashtags.add(token.value);
  }
  return { mentions: [...mentions], hashtags: [...hashtags] };
}

/** The first link of a text as written, or null: the one a post's card is drawn for (ADR 0024). */
export function firstLink(text: string): string | null {
  return tokenize(text).find((token) => token.type === 'url')?.value ?? null;
}

// --- hashtag pages -------------------------------------------------------------
const HASHTAG_PATTERN = /^[\p{L}\p{N}_]+$/u;
const TAG_CHARACTERS = 'A tag can only have letters, digits and underscores';

/** A tag as it appears in a URL (`/tags/:tag`): a leading `#` is tolerated, case is folded. */
export const hashtagSchema = z.pipe(
  z.pipe(
    z.string().check(z.trim()),
    z.transform((value) => (value.startsWith('#') ? value.slice(1) : value)),
  ),
  z
    .string()
    .check(
      z.toLowerCase(),
      z.minLength(1, 'Enter a tag'),
      z.maxLength(HASHTAG_MAX_LENGTH, tooLong(HASHTAG_MAX_LENGTH, 'This tag')),
      z.regex(HASHTAG_PATTERN, TAG_CHARACTERS),
      z.regex(HAS_LETTER, 'A tag needs at least one letter'),
    ),
);

export const trendingTagSchema = z.object({
  tag: z.string(),
  /**
   * Posts carrying the tag that the reader can open, however old: what the tag's page lists.
   * The window only ranks the tags (ADR 0013 amendment 2026-12-22).
   */
  count: z.int().check(z.nonnegative()),
});
export type TrendingTag = z.infer<typeof trendingTagSchema>;

export const trendingTagListSchema = paginatedSchema(trendingTagSchema);
export type TrendingTagList = z.infer<typeof trendingTagListSchema>;

/**
 * `GET /tags/suggest?q=`: what the writer has typed after `#`, folded like a tag (a leading
 * `#` tolerated, lower-cased); unlike a whole tag it needs no letter yet.
 */
export const tagSuggestQuerySchema = z.object({
  q: z.pipe(
    z.pipe(
      z.string().check(z.trim()),
      z.transform((value) => (value.startsWith('#') ? value.slice(1) : value)),
    ),
    z
      .string()
      .check(
        z.toLowerCase(),
        z.minLength(1, 'Type something after #'),
        z.maxLength(HASHTAG_MAX_LENGTH, tooLong(HASHTAG_MAX_LENGTH, 'This tag')),
        z.regex(HASHTAG_PATTERN, TAG_CHARACTERS),
      ),
  ),
});
export type TagSuggestQuery = z.output<typeof tagSuggestQuerySchema>;

export const trendingQuerySchema = z.object({
  limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(20)), 5),
});
export type TrendingQuery = z.output<typeof trendingQuerySchema>;

const KEYCAP = /[0-9#*]\uFE0F?\u20E3/u;
const KEYCAPS = new RegExp(KEYCAP.source, 'gu');
/** What an emoji is built from: pictographs, skin tones, joiners, variation selectors, flags, tags. */
const EMOJI_PART =
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D|\uFE0F|[\u{E0020}-\u{E007F}]/gu;
const PICTOGRAPH = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

/**
 * Nothing but emoji, and spaces between them: the "Speechless" badge (ADR 0021) and a chat
 * message shown large without its bubble.
 */
export function isEmojiOnly(text: string): boolean {
  const compact = text.replace(/\s+/gu, '');
  if (!PICTOGRAPH.test(compact) && !KEYCAP.test(compact)) return false;
  return compact.replace(KEYCAPS, '').replace(EMOJI_PART, '') === '';
}

/**
 * How many emoji a text holds, as one sees them: grapheme clusters, so a family joined with
 * zero-width joiners, a flag or a skin tone counts once. Spaces do not count.
 */
export function emojiCount(text: string): number {
  let count = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
    text,
  )) {
    if (segment.trim() !== '') count += 1;
  }
  return count;
}
