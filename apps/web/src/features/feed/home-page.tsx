import { Suspense, lazy } from 'react';
import { useCurrentUser } from '@/features/auth/current-user';
import { PostComposer } from '@/features/posts/post-composer';
import { usePageTitle } from '@/lib/use-page-title';
import { Feed } from './feed';

// A chunk of its own: the checklist matters to newcomers only and stays off the first paint.
const GettingStartedCard = lazy(async () => ({
  default: (await import('@/features/achievements/getting-started-card')).GettingStartedCard,
}));

// The stories of the day (ADR 0026): a chunk of its own, with the room it takes kept for it.
const StoryRow = lazy(async () => ({
  default: (await import('@/features/stories/story-row')).StoryRow,
}));

// "New posts" (R21) has nothing to show on the first paint: it loads behind it.
const FreshPosts = lazy(async () => ({ default: (await import('./fresh-posts')).FreshPosts }));

export function HomePage() {
  usePageTitle('Home');
  const me = useCurrentUser();
  return (
    <div className="space-y-4">
      <h1 className="sr-only">Home</h1>
      <Suspense fallback={<div className="bg-card h-[98px] rounded-xl border shadow-sm" />}>
        <StoryRow />
      </Suspense>
      {me.settings.hideGettingStarted ? null : (
        <Suspense fallback={null}>
          <GettingStartedCard />
        </Suspense>
      )}
      <PostComposer />
      <Suspense fallback={null}>
        <FreshPosts />
      </Suspense>
      <Feed />
    </div>
  );
}
