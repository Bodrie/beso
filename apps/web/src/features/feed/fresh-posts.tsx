import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Post } from '@beso/shared';
import { ArrowUpIcon } from 'lucide-react';
import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { fetchFeed } from '@/lib/api/posts';
import { type Pages, flattenPages } from '@/lib/infinite';
import { queryKeys } from '@/lib/query-keys';

/** Away for less than this, the pushes that arrived meanwhile are trusted to have said it all. */
const AWAY_MS = 30_000;

/** A feed item is a post or somebody's repost of it. */
const itemKey = (post: Post | undefined) => (post ? `${post.id}|${post.repost?.at ?? ''}` : '');

/**
 * "New posts" over the home feed (R21). The feed never moves under the reader: what arrives
 * raises this offer, and pressing it reads the top of the feed again and goes there.
 *
 * Two things raise it. A push: followers get `activity:new` for every post, repost and quote,
 * by the rule the feed itself applies (`receiveActivity` sets `queryKeys.posts.fresh`). And
 * coming back: a phone that slept got no pushes, so when the tab is shown again after a while
 * the top of the feed is asked for and compared with what is on screen. Any reading of the
 * feed's first page takes the offer down (`feedQueryOptions`).
 */
export function FreshPosts() {
  const queryClient = useQueryClient();
  const { data: fresh } = useQuery({
    queryKey: queryKeys.posts.fresh,
    queryFn: () => false,
    initialData: false,
    staleTime: Infinity,
  });

  useEffect(() => {
    const check = async () => {
      try {
        const newest = (await fetchFeed({})).items[0];
        const shown = flattenPages(queryClient.getQueryData<Pages<Post>>(queryKeys.posts.feed))[0];
        if (newest && itemKey(newest) !== itemKey(shown)) {
          queryClient.setQueryData(queryKeys.posts.fresh, true);
        }
      } catch {
        // Nothing to say when the check fails: the feed is as stale as it was.
      }
    };
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt === 0 || Date.now() - hiddenAt < AWAY_MS) return;
      hiddenAt = 0;
      void check();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [queryClient]);

  const show = () => {
    // Only the first page is read again; the pages further down would be read one after the
    // other, and the reader is on the way to the top.
    queryClient.setQueryData<Pages<Post>>(
      queryKeys.posts.feed,
      (data) => data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
    );
    void queryClient.refetchQueries({ queryKey: queryKeys.posts.feed, exact: true });
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
    // The button goes with the offer: focus moves to the page, not to nowhere.
    document.getElementById('main')?.focus({ preventScroll: true });
  };

  // No height and no margin of its own, so the feed stays where it is whether or not there is
  // an offer; it keeps below the header while the page scrolls. An `output`, so a screen reader
  // hears the offer arrive.
  return (
    <output
      aria-label="Feed updates"
      className="pointer-events-none sticky top-20 z-10 mb-0 flex h-0 justify-center"
    >
      {fresh ? (
        <Button size="sm" className="pointer-events-auto rounded-full shadow-md" onClick={show}>
          <ArrowUpIcon /> New posts
        </Button>
      ) : null}
    </output>
  );
}
