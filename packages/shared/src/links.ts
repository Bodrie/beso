import * as z from 'zod/mini';
import { storedImageSchema } from './uploads.js';

/** What a link card shows at most; the API cuts what the page says to these. */
export const LINK_TITLE_MAX_LENGTH = 200;
export const LINK_DESCRIPTION_MAX_LENGTH = 300;

/**
 * The card of a post's first link (ADR 0024): read from the page by the API, never by the
 * reader's browser. The picture is a copy on our own storage.
 */
export const linkCardSchema = z.object({
  /** The address as the post carries it: where the card leads. */
  url: z.string(),
  /** The host the page was read from, redirects followed: the one line the page cannot choose. */
  site: z.string(),
  title: z.string(),
  description: z.nullable(z.string()),
  image: z.nullable(storedImageSchema),
});
export type LinkCard = z.infer<typeof linkCardSchema>;

/** `post:link`: the card of one of the member's own posts was read after the post was saved. */
export const postLinkPayloadSchema = z.object({ postId: z.uuid(), link: linkCardSchema });
export type PostLinkPayload = z.infer<typeof postLinkPayloadSchema>;
