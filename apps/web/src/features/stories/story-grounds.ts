import type { StoryBackground } from '@beso/shared/stories';

/**
 * The colours behind the names (ADR 0026): each ground with the colour of the words on it,
 * from the tokens of `index.css`. Written out in full so the stylesheet contains them.
 */
export const STORY_GROUNDS: Record<StoryBackground, string> = {
  ocean: 'bg-story-ocean text-story-foreground',
  sunset: 'bg-story-sunset text-story-foreground',
  forest: 'bg-story-forest text-story-foreground',
  plum: 'bg-story-plum text-story-foreground',
  slate: 'bg-story-slate text-story-foreground',
  sand: 'bg-story-sand text-story-sand-foreground',
};

export const STORY_GROUND_NAMES: Record<StoryBackground, string> = {
  ocean: 'Ocean',
  sunset: 'Sunset',
  forest: 'Forest',
  plum: 'Plum',
  slate: 'Slate',
  sand: 'Sand',
};

const isGround = (name: string): name is StoryBackground => name in STORY_GROUNDS;

/** A stored name that this build does not know (a newer API) falls back to the first ground. */
export function groundClass(background: string | null): string {
  return background !== null && isGround(background)
    ? STORY_GROUNDS[background]
    : STORY_GROUNDS.ocean;
}
