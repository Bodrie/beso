/**
 * How long a stored file may be kept by whoever fetched it. In production Caddy answers these
 * addresses from the volume itself and says the same (`apps/web/docker/Caddyfile`; the test
 * beside this file reads it): change both together.
 */

/** An upload never changes under its key, so it is kept for good. */
export const LASTING_CACHE = 'public, max-age=31536000, immutable';

/**
 * A story's picture is taken away after its day (ADR 0026): no shared cache keeps it, so the
 * address stops answering when the file goes, and a browser keeps it for an hour.
 */
export const STORY_CACHE = 'private, max-age=3600';

export const cacheControlFor = (kind: string): string =>
  kind === 'story' ? STORY_CACHE : LASTING_CACHE;
