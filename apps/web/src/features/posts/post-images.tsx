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
  /** A single picture's height limit in rem (the card's, taller on the post page, lower in an embed). */
  maxHeightRem?: number;
  className?: string;
};

/** The widest a picture's frame gets: the main column (`max-w-2xl`), in rem. */
const WIDEST_FRAME_REM = 42;

/**
 * A single picture's frame (B, 2026-12-21): the card's width, as tall as the picture at that
 * width up to the height limit, so the stored size reserves the space before the file arrives.
 * The picture shows whole inside it; where the limit makes it narrower than the frame, the sides
 * are a blurred copy of it. Without a stored size the picture sizes itself once loaded.
 */
function singleFrame(image: StoredImage, maxHeightRem: number) {
  if (!image.width || !image.height) return null;
  const ratio = image.width / image.height;
  return {
    style: { aspectRatio: `${image.width} / ${image.height}`, maxHeight: `${maxHeightRem}rem` },
    // Only a picture that can come out narrower than the frame needs the copy behind it.
    backdrop: ratio * maxHeightRem < WIDEST_FRAME_REM,
  } satisfies { style: CSSProperties; backdrop: boolean };
}

/**
 * The pictures of a post (D2). One picture shows whole across the card within a height limit,
 * its size reserving the space before it arrives; two to four share a 16:9 grid whose cells crop
 * them (the viewer shows them whole), so a card never jumps while they load.
 */
export function PostImages({ images, alt, onOpen, maxHeightRem = 32, className }: PostImagesProps) {
  const count = images.length;
  const [first] = images;
  if (!first) return null;
  const single = count === 1;
  const frame = single ? singleFrame(first, maxHeightRem) : null;

  // In the grid and the frame the pictures are taken out of the flow, so a large one cannot
  // stretch its box; a picture without a stored size sizes the box instead.
  const cellClass = single && !frame ? 'block w-full' : 'relative block size-full min-h-0';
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
        style={single && !frame ? { maxHeight: `${maxHeightRem}rem` } : undefined}
        className={
          !single
            ? 'absolute inset-0 size-full object-cover'
            : frame
              ? 'absolute inset-0 size-full object-contain'
              : 'block h-auto w-auto max-w-full'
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
      style={frame?.style}
      className={cn(
        'overflow-hidden rounded-lg border',
        !single && cn(pictureGridClass(count), 'gap-0.5'),
        single && (frame ? 'bg-muted relative w-full' : 'w-fit max-w-full'),
        className,
      )}
    >
      {frame?.backdrop ? (
        <img
          src={first.url}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          data-backdrop=""
          // Scaled past the frame so the blur's soft edge stays outside it; dimmed so the picture
          // in front stands out.
          className="absolute inset-0 size-full scale-125 object-cover blur-2xl brightness-75 dark:brightness-50"
        />
      ) : null}
      {images.map(picture)}
    </div>
  );
}
