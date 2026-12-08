import { type UserList, userListSchema } from '@beso/shared';
import {
  type CreateStoryInput,
  type Story,
  type StoryFeed,
  type StoryGroup,
  storyFeedSchema,
  storyGroupSchema,
  storySchema,
} from '@beso/shared/stories';
import { api } from './client';
import { type PageOptions, queryString } from './query';

/**
 * Stories (ADR 0026). A module of its own that only the lazy story screens import, like the
 * schemas it reads with: nothing of it is on the first paint.
 */
export const fetchStoryFeed = (signal?: AbortSignal): Promise<StoryFeed> =>
  api.get('/stories/feed', storyFeedSchema, { signal });

export const fetchUserStories = (userId: string, signal?: AbortSignal): Promise<StoryGroup> =>
  api.get(`/users/${userId}/stories`, storyGroupSchema, { signal });

export const createStory = (input: CreateStoryInput): Promise<Story> =>
  api.post('/stories', input, { schema: storySchema });

export const deleteStory = (storyId: string): Promise<void> => api.delete(`/stories/${storyId}`);

/** The viewer opened it; the API counts it once. */
export const viewStory = async (storyId: string): Promise<void> => {
  await api.post(`/stories/${storyId}/view`, undefined);
};

/** Who opened one of the viewer's own stories, newest first. */
export const fetchStoryViewers = (
  storyId: string,
  { cursor, signal }: PageOptions,
): Promise<UserList> =>
  api.get(`/stories/${storyId}/viewers${queryString({ cursor })}`, userListSchema, { signal });
