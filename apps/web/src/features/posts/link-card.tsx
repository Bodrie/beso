import type { LinkCard as LinkCardData } from '@beso/shared';
import { cn } from 'cn';

/**
 * The card of a post's first link (ADR 0024). Everything on it was read by the API, and the
 * picture comes from our own storage: showing it tells no other site that the reader exists,
 * only following the link does. The host is the line the page could not choose.
 */
export function LinkCard({ link, className }: { link: LinkCardData; className?: string }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={cn(
        'group/link hover:bg-muted/50 block overflow-hidden rounded-lg border transition-colors',
        className,
      )}
    >
      {link.image ? (
        <img
          src={link.image.url}
          alt=""
          loading="lazy"
          decoding="async"
          className="bg-muted aspect-[1.91/1] w-full border-b object-cover"
        />
      ) : null}
      {/* Paragraphs, not spans: the lines stay apart in the link's name whatever the styles do. */}
      <div className="px-3 py-2.5">
        <p className="text-muted-foreground truncate text-xs">{link.site}</p>
        <p className="mt-0.5 line-clamp-2 text-sm font-semibold break-words group-hover/link:underline">
          {link.title}
        </p>
        {link.description ? (
          <p className="text-muted-foreground mt-0.5 line-clamp-2 text-sm break-words">
            {link.description}
          </p>
        ) : null}
      </div>
    </a>
  );
}
