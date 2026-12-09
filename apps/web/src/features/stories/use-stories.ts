import {
  type QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { Paginated } from '@beso/shared';
import type { CreateStoryInput, Story, StoryGroup } from '@beso/shared/stories';
import { toast } from 'sonner';
import { isApiClientError } from '@/lib/api/client';
import {
  createStory,
  deleteStory,
  fetchStoryFeed,
  fetchStoryViewers,
  fetchUserStories,
  viewStory,
} from '@/lib/api/stories';
import { NO_CURSOR } from '@/lib/infinite';
import { queryKeys } from '@/lib/query-keys';
import { stillShowing } from './story-time';

/**
 * The row is read when Home opens and when the tab is looked at again, and at once when someone
 * the viewer follows shares a story (`story:new`, which `ChatProvider` answers by marking these
 * queries stale).
 */
const STALE_MS = 60 * 1000;

export const storyFeedQueryOptions = queryOptions({
  queryKey: queryKeys.stories.feed,
  queryFn: ({ signal }) => fetchStoryFeed(signal),
  staleTime: STALE_MS,
  refetchOnWindowFocus: true,
});

/** The stories of the viewer and of the people they follow, one group per member. */
export function useStoryFeed() {
  return useQuery(storyFeedQueryOptions);
}

export const userStoriesQueryOptions = (userId: string) =>
  queryOptions({
    queryKey: queryKeys.stories.byUser(userId),
    queryFn: ({ signal }) => fetchUserStories(userId, signal),
    staleTime: STALE_MS,
  });

/** One member's stories on show, for their profile. */
export function useUserStories(userId: string, enabled = true) {
  return useQuery({ ...userStoriesQueryOptions(userId), enabled });
}

/** A group over other stories: `seen` is said of the stories it has now. */
const regroup = (group: StoryGroup, update: (story: Story) => Story | null): StoryGroup => {
  const stories = group.stories.flatMap((story) => update(story) ?? []);
  return { ...group, stories, seen: stories.every((story) => story.seen) };
};

/**
 * A story's day may end while the tab that loaded it stays open: what is past its time is left
 * out wherever stories are drawn, and a member with nothing left leaves the row. A member whose
 * only unopened story ended has nothing new any more, and their ring says so.
 */
export function showing(groups: readonly StoryGroup[], now = Date.now()): StoryGroup[] {
  return groups
    .map((group) => regroup(group, (story) => (stillShowing(story.expiresAt, now) ? story : null)))
    .filter((group) => group.stories.length > 0);
}

/** Changes a story in every cached copy (the row and the profiles); `null` takes it out. */
function updateStories(queryClient: QueryClient, update: (story: Story) => Story | null): void {
  queryClient.setQueryData<Paginated<StoryGroup>>(
    queryKeys.stories.feed,
    (feed) =>
      feed && {
        ...feed,
        items: feed.items
          .map((group) => regroup(group, update))
          .filter((group) => group.stories.length > 0),
      },
  );
  queryClient.setQueriesData<StoryGroup>(
    { queryKey: [...queryKeys.stories.all, 'user'] },
    (group) => group && regroup(group, update),
  );
}

/**
 * The viewer opened a story. The mark is set at once in every copy (it is idempotent, and the
 * ring should not wait for the server); a failure is not shown: the story was seen, and the
 * next read of the row says what the server holds.
 */
export function useViewStory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: viewStory,
    onMutate: (storyId) => {
      updateStories(queryClient, (story) =>
        story.id === storyId && !story.seen ? { ...story, seen: true } : story,
      );
    },
  });
}

export function useCreateStory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateStoryInput) => createStory(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.stories.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.achievements.all });
      toast.success('Your story is up for a day');
    },
    onError: (error) =>
      toast.error(isApiClientError(error) ? error.message : 'Could not share the story'),
  });
}

/** Not optimistic: it follows a confirmation, and a story that is gone is gone. */
export function useDeleteStory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteStory,
    onSuccess: (_result, storyId) => {
      updateStories(queryClient, (story) => (story.id === storyId ? null : story));
      toast.success('Story taken down');
    },
    onError: () => toast.error('Could not take the story down'),
  });
}

/** Who opened one of the viewer's own stories; asked only while the list is open. */
export function useStoryViewers(storyId: string, enabled: boolean) {
  return useInfiniteQuery({
    ...infiniteQueryOptions({
      queryKey: queryKeys.stories.viewers(storyId),
      queryFn: ({ pageParam, signal }) => fetchStoryViewers(storyId, { cursor: pageParam, signal }),
      initialPageParam: NO_CURSOR,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
    enabled,
  });
}
