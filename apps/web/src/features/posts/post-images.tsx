import type { StoredImage } from '@beso/shared';
import { cn } from 'cn';
import type { CSSProperties } from 'react';
import { pictureGridClass } from './picture-grid';

type PostImagesProps = {
  images: readonly StoredImage[];
  /** "Posted by Alice": the pictures' alternative text when they cannot be opened. */
  alt: string;
  /** Opens the viewer at that picture; without it the pictures are plain images (quote embeds). */
  onOpen?: (index: number) => void;
  /**
   * A single picture's height limit, a CSS length (the card's, taller on the post page, lower in
   * an embed).
   */
  maxHeight?: string;
  className?: string;
};

/**
 * The width of a single picture's frame: as wide as the card allows without passing the height
 * limit, so the picture shows whole (a portrait is narrower, never cut). The stored size gives
 * the proportions before the file arrives; without one the picture sizes itself once loaded.
 */
function singleFrame(image: StoredImage, maxHeight: string): CSSProperties | undefined {
  if (!image.width || !image.height) return undefined;
  const ratio = Math.round((image.width / image.height) * 10_000) / 10_000;
  return { width: `min(100%, calc(${maxHeight} * ${ratio}))` };
}

/**
 * The pictures of a post (D2). One picture keeps its own proportions and shows whole within a
 * height limit, its size reserving the space before it arrives; two to four share a 16:9 grid
 * whose cells crop them (the viewer shows them whole), so a card never jumps while they load.
 */
export function PostImages({
  images,
  alt,
  onOpen,
  maxHeight = '32rem',
  className,
}: PostImagesProps) {
  const count = images.length;
  const [first] = images;
  if (!first) return null;
  const single = count === 1;
  const frame = single ? singleFrame(first, maxHeight) : undefined;

  // In the grid the pictures are taken out of the flow, so a large one cannot stretch its cell.
  const cellClass = single ? 'block w-full' : 'relative block size-full min-h-0';
  const picture = (image: StoredImage, index: number) => {
    const img = (
      <img
        src={image.url}
        width={image.width ?? undefined}
        height={image.height ?? undefined}
        // Inside a button the button's name speaks for it.
        alt={onOpen ? '' : single ? alt : `${alt}, ${index + 1} of ${count}`}
        loading="lazy"
        decoding="async"
        // Without a stored size the limit is the picture's own, its width following its height.
        style={single && !frame ? { maxHeight } : undefined}
        className={
          single
            ? cn('block h-auto', frame ? 'w-full' : 'w-auto max-w-full')
            : 'absolute inset-0 size-full object-cover'
        }
      />
    );
    if (!onOpen) {
      return (
        <div key={image.url} className={cellClass}>
          {img}
        </div>
      );
    }
    return (
      <button
        key={image.url}
        type="button"
        aria-label={single ? 'Open picture' : `Open picture ${index + 1} of ${count}`}
        aria-haspopup="dialog"
        // A double tap on the picture likes the post; a single one opens it (`useDoubleTap`).
        data-double-tap=""
        className={cn(
          cellClass,
          'focus-visible:outline-ring cursor-zoom-in focus-visible:outline-3 focus-visible:-outline-offset-3',
        )}
        onClick={() => onOpen(index)}
      >
        {img}
      </button>
    );
  };

  return (
    <div
      style={frame}
      className={cn(
        'overflow-hidden rounded-lg border',
        single ? !frame && 'w-fit max-w-full' : cn(pictureGridClass(count), 'gap-0.5'),
        className,
      )}
    >
      {images.map(picture)}
    </div>
  );
}
