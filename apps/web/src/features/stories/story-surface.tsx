import type { Story } from '@beso/shared/stories';
import { cn } from 'cn';
import { groundClass } from './story-grounds';

type StorySurfaceProps = {
  /** A story, or what a chat message cites of one: the same three things show it. */
  story: Pick<Story, 'text'> & {
    image: { url: string } | null;
    background: string | null;
  };
  /** A small tile (the chat's quote): the words shrink with it. */
  small?: boolean;
  /** The whole picture inside the frame (the viewer), not the frame filled (tiles, previews). */
  contain?: boolean;
  className?: string;
};

/**
 * What a story shows (ADR 0026): its picture, with the line under it if it has one, or its
 * words on their ground. The frame's size and shape are the caller's.
 */
export function StorySurface({
  story,
  small = false,
  contain = false,
  className,
}: StorySurfaceProps) {
  if (story.image) {
    return (
      <div className={cn('bg-story-stage relative overflow-hidden', className)}>
        <img
          src={story.image.url}
          alt={story.text ?? ''}
          draggable={false}
          className={cn('size-full', contain ? 'object-contain' : 'object-cover')}
        />
        {story.text && !small ? (
          <p className="bg-story-stage/75 text-story-foreground absolute inset-x-0 bottom-0 px-4 py-3 text-center text-base break-words whitespace-pre-wrap">
            {story.text}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div
      className={cn(
        'flex items-center justify-center overflow-hidden text-center',
        small ? 'p-2' : 'p-6',
        groundClass(story.background),
        className,
      )}
    >
      <p
        className={cn(
          'font-semibold break-words whitespace-pre-wrap',
          small ? 'line-clamp-4 text-[11px] leading-tight' : 'text-2xl leading-snug',
        )}
      >
        {story.text}
      </p>
    </div>
  );
}
