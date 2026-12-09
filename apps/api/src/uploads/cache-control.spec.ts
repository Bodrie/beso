import { readFile } from 'node:fs/promises';
import { IMAGE_UPLOAD_KINDS } from '@beso/shared';
import { LASTING_CACHE, STORY_CACHE, cacheControlFor } from './cache-control.js';

describe('cache headers of stored files', () => {
  it("keeps every upload for good, except a story's picture", () => {
    for (const kind of [...IMAGE_UPLOAD_KINDS, 'voice', 'link']) {
      expect(cacheControlFor(kind)).toBe(kind === 'story' ? STORY_CACHE : LASTING_CACHE);
    }
    expect(STORY_CACHE).toMatch(/^private, max-age=\d+$/);
  });

  it('says what the web server says for the same files in production', async () => {
    const caddyfile = await readFile(
      new URL('../../../web/docker/Caddyfile', import.meta.url),
      'utf8',
    );
    expect(caddyfile).toContain(`header @story Cache-Control "${STORY_CACHE}"`);
    expect(caddyfile).toContain(`header @lasting Cache-Control "${LASTING_CACHE}"`);
  });
});
