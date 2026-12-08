import type { LinkCard } from '@beso/shared';
import type { Prisma } from '../generated/prisma/client.js';

/** What a response needs of a link's row to draw its card. */
export const linkCardSelect = {
  url: true,
  status: true,
  site: true,
  title: true,
  description: true,
  imageKey: true,
  imageWidth: true,
  imageHeight: true,
} satisfies Prisma.LinkPreviewSelect;

export type LinkCardRow = Prisma.LinkPreviewGetPayload<{ select: typeof linkCardSelect }>;

/** The card, once the page was read and had something to show; null until then and otherwise. */
export function toLinkCard(row: LinkCardRow | null, assetsBase: string): LinkCard | null {
  if (!row || row.status !== 'ready' || row.title === null || row.site === null) return null;
  return {
    url: row.url,
    site: row.site,
    title: row.title,
    description: row.description,
    image:
      row.imageKey === null
        ? null
        : { url: `${assetsBase}/${row.imageKey}`, width: row.imageWidth, height: row.imageHeight },
  };
}
