import { STORY_BACKGROUNDS, type StoryGroup, createStorySchema } from '@beso/shared/stories';
import { HttpResponse, http } from 'msw/http';
import { API, apiError, unauthorized } from './auth';
import { type MockStory, mockDb, paginate, seedStory, toPublic, toStory } from './db';

const param = (value: string | readonly string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? '';
const notFound = () => apiError(404, 'NOT_FOUND', 'Story not found');
const noContent = () => new HttpResponse(null, { status: 204 });
const onShow = (story: MockStory) => Date.parse(story.expiresAt) > Date.now();
const newest = (group: StoryGroup) => group.stories.at(-1)?.createdAt ?? '';

/** One member's stories as `viewerId` reads them; `canReply` is the member's chat rule (R23). */
function groupOf(stories: MockStory[], viewerId: string): StoryGroup | null {
  const [first] = stories;
  if (!first) return null;
  const author = mockDb.users.find((user) => user.id === first.author.id);
  const read = stories.map((story) => toStory(story, viewerId));
  return {
    user: first.author,
    stories: read,
    seen: read.every((story) => story.seen),
    canReply:
      first.author.id !== viewerId && author !== undefined && toPublic(author, viewerId).canMessage,
  };
}

/** Stories as the fake API serves them (ADR 0026): the rules of the real one, in memory. */
export const storyHandlers = [
  http.get(`${API}/stories/feed`, () => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const shown = new Set([
      viewerId,
      ...mockDb.follows.filter((f) => f.followerId === viewerId).map((f) => f.followingId),
    ]);
    const muted = new Set(
      mockDb.mutes.filter((mute) => mute.muterId === viewerId).map((mute) => mute.mutedId),
    );
    const members = [...new Set(mockDb.stories.filter(onShow).map((story) => story.author.id))];
    const groups = members
      .filter((id) => shown.has(id) && !muted.has(id))
      .flatMap(
        (id) =>
          groupOf(
            mockDb.stories.filter((story) => onShow(story) && story.author.id === id),
            viewerId,
          ) ?? [],
      );
    const place = (group: StoryGroup) => (group.user.id === viewerId ? 0 : group.seen ? 2 : 1);
    return HttpResponse.json({
      items: groups.toSorted((a, b) => place(a) - place(b) || newest(b).localeCompare(newest(a))),
      nextCursor: null,
    });
  }),

  http.get(`${API}/users/:userId/stories`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const member = mockDb.users.find((user) => user.id === param(params.userId));
    if (!member) return apiError(404, 'NOT_FOUND', 'User not found');
    const profile = toPublic(member, viewerId);
    const closed =
      profile.blocked ||
      profile.blockedMe ||
      (profile.isPrivate && !profile.followedByMe && member.id !== viewerId);
    const group = closed
      ? null
      : groupOf(
          mockDb.stories.filter((story) => onShow(story) && story.author.id === member.id),
          viewerId,
        );
    return HttpResponse.json(
      group ?? {
        user: {
          id: member.id,
          username: member.username,
          name: member.name,
          avatarUrl: member.avatarUrl,
          ring: member.ring,
        },
        stories: [],
        seen: true,
        canReply: false,
      },
    );
  }),

  http.post(`${API}/stories`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const body = createStorySchema.safeParse(await request.json());
    if (!body.success) return apiError(400, 'VALIDATION_ERROR', 'Validation failed');
    const story = seedStory(mockDb.user, {
      text: body.data.text ? body.data.text : null,
      image: body.data.imageKey
        ? {
            url: `http://localhost/api/v1/uploads/${body.data.imageKey}`,
            width: 1080,
            height: 1920,
          }
        : null,
      background: body.data.imageKey ? null : (body.data.background ?? STORY_BACKGROUNDS[0]),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    });
    return HttpResponse.json(toStory(story, mockDb.user.id), { status: 201 });
  }),

  http.get(`${API}/stories/:id/viewers`, ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const story = mockDb.stories.find((item) => item.id === param(params.id));
    if (!story || story.author.id !== viewerId) return notFound();
    const viewers = story.seenBy
      .toReversed()
      .flatMap((id) => mockDb.users.filter((user) => user.id === id))
      .map((user) => toPublic(user, viewerId));
    return HttpResponse.json(paginate(viewers, new URL(request.url)));
  }),

  http.post(`${API}/stories/:id/view`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const story = mockDb.stories.find((item) => item.id === param(params.id));
    if (!story || !onShow(story)) return notFound();
    if (story.author.id !== viewerId && !story.seenBy.includes(viewerId)) {
      story.seenBy.push(viewerId);
    }
    return noContent();
  }),

  http.delete(`${API}/stories/:id`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const story = mockDb.stories.find((item) => item.id === param(params.id));
    if (!story) return notFound();
    if (story.author.id !== mockDb.user.id) {
      return apiError(403, 'FORBIDDEN', 'You can only take down your own stories');
    }
    mockDb.stories = mockDb.stories.filter((item) => item.id !== story.id);
    return noContent();
  }),
];
