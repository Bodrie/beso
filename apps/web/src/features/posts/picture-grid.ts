import { cn } from 'cn';

/** Cells of the 2–4 grid: three pictures put the first one tall on the left. */
const gridClass: Record<number, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-2 grid-rows-2 [&>*:first-child]:row-span-2',
  4: 'grid-cols-2 grid-rows-2',
};

/**
 * The 16:9 frame of a post's 2–4 pictures, each cut to its cell. The card draws them in it and the
 * composer lays its previews out in the same frame, so the author sees the crop the post will show.
 */
export function pictureGridClass(count: number) {
  return cn('grid aspect-video', gridClass[count]);
}
