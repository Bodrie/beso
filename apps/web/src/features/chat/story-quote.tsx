import type { StoryRef } from '@beso/shared';
import { StorySurface } from '@/features/stories/story-surface';
import { stillShowing } from '@/features/stories/story-time';

/**
 * The story a message answers (ADR 0026), above the words: a small copy of it while its day
 * lasts, and a frame saying so afterwards. The message carries the story's end, so a bubble
 * loaded before it stops showing the story when the time comes, without asking the server.
 */
export function StoryQuote({ story, mine }: { story: StoryRef; mine: boolean }) {
  if (!('id' in story) || !stillShowing(story.expiresAt)) {
    return (
      <p className="mb-1 rounded-lg border border-dashed px-3 py-2 text-sm italic opacity-80">
        This story is no longer available
      </p>
    );
  }
  return (
    <div className="mb-1 flex items-center gap-2.5">
      <StorySurface story={story} small className="aspect-[9/16] h-20 shrink-0 rounded-md" />
      <span className="text-xs opacity-80">
        {mine ? 'You answered their story' : 'Answered your story'}
      </span>
    </div>
  );
}
