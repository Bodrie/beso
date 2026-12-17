import {
  type AccountExport,
  type Report,
  createReportSchema,
  deleteAccountSchema,
  updateProfileSchema,
  updateSettingsSchema,
} from '@beso/shared';
import { HttpResponse, http } from 'msw/http';
import { TEST_PASSWORD, summaryOf, testId } from '../fixtures';
import { API, apiError, unauthorized } from './auth';
import { mockDb, paginate, toPublic } from './db';

const param = (value: string | readonly string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? '';
const notFound = () => apiError(404, 'NOT_FOUND', 'User not found');
const noContent = () => new HttpResponse(null, { status: 204 });
const assetUrl = (key: string) => `http://localhost/api/v1/uploads/${key}`;

const follows = (followerId: string, followingId: string) =>
  mockDb.follows.some((f) => f.followerId === followerId && f.followingId === followingId);

export const userHandlers = [
  http.patch(`${API}/users/me/settings`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const body = updateSettingsSchema.parse(await request.json());
    mockDb.user.settings = {
      ...mockDb.user.settings,
      ...Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)),
    };
    return HttpResponse.json({ user: mockDb.user });
  }),

  http.get(`${API}/users/me/export`, () => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user;
    mockDb.calls.exports += 1;
    const data: AccountExport = {
      exportedAt: new Date().toISOString(),
      user: me,
      games: [],
      achievements: [],
      posts: mockDb.posts
        .filter((post) => post.author.id === me.id)
        .map((post) => ({
          id: post.id,
          content: post.content,
          imageUrls: post.images.map((image) => image.url),
          hashtags: post.hashtags,
          achievementKey: post.achievement,
          poll: post.poll
            ? {
                closesAt: post.poll.closesAt,
                options: post.poll.options.map((o) => ({ text: o.text, votes: o.votes ?? 0 })),
              }
            : null,
          createdAt: post.createdAt,
          editedAt: post.editedAt,
          revisions: [],
        })),
      comments: [],
      likes: [],
      bookmarks: [],
      reposts: [],
      reactions: [],
      pollVotes: [],
      following: [],
      followers: [],
      followRequests: { sent: [], received: [] },
      stories: [],
      storyViews: [],
      passkeys: [],
      google: null,
      invite: { code: null, invitedBy: null },
      messages: [],
      uploads: [],
      messageReactions: [],
    };
    return HttpResponse.json(data);
  }),

  http.delete(`${API}/users/me`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const body = deleteAccountSchema.parse(await request.json());
    if (body.password !== TEST_PASSWORD) {
      return apiError(400, 'VALIDATION_ERROR', 'Validation failed', { password: 'Wrong password' });
    }
    const gone = mockDb.user.id;
    mockDb.calls.deletions += 1;
    mockDb.users = mockDb.users.filter((user) => user.id !== gone);
    mockDb.posts = mockDb.posts.filter((post) => post.author.id !== gone);
    mockDb.user = null;
    return new HttpResponse(null, { status: 204 });
  }),

  http.get(`${API}/users`, ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    if (q.length > 80) {
      return apiError(400, 'VALIDATION_ERROR', 'Validation failed', { q: 'Too long' });
    }
    const users = mockDb.users
      .filter((user) => !q || user.name.toLowerCase().includes(q) || user.username.includes(q))
      .map((user) => toPublic(user, viewer.id));
    return HttpResponse.json(paginate(users, url));
  }),

  http.get(`${API}/users/suggestions`, ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const limit = Number(new URL(request.url).searchParams.get('limit') ?? 5);
    const items = mockDb.users
      .map((user) => toPublic(user, viewer.id))
      .filter((user) => user.id !== viewer.id && !user.followedByMe)
      .slice(0, limit);
    return HttpResponse.json({ items, nextCursor: null });
  }),

  http.get(`${API}/users/by-username/:username`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const user = mockDb.users.find((candidate) => candidate.username === param(params.username));
    return user ? HttpResponse.json(toPublic(user, mockDb.user.id)) : notFound();
  }),

  http.patch(`${API}/users/me`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user;
    const body = updateProfileSchema.parse(await request.json());
    if (
      body.username !== undefined &&
      mockDb.users.some((user) => user.id !== me.id && user.username === body.username)
    ) {
      return apiError(409, 'CONFLICT', 'Already in use', { username: 'This username is taken' });
    }

    const { avatarKey, coverKey, avatarPreset, coverPreset, ...rest } = body;
    for (const [key, value] of Object.entries(rest)) {
      if (value !== undefined) Object.assign(me, { [key]: value });
    }
    // Like the API: a ready-made picture replaces an upload, an upload replaces it.
    if (avatarPreset) {
      me.avatarPreset = avatarPreset;
      me.avatarUrl = assetUrl(`preset/avatar-${avatarPreset}.webp`);
    } else if (avatarKey !== undefined) {
      me.avatarPreset = null;
      me.avatarUrl = avatarKey ? assetUrl(avatarKey) : null;
    } else if (avatarPreset === null) {
      me.avatarPreset = null;
      me.avatarUrl = null;
    }
    if (coverPreset) {
      me.coverPreset = coverPreset;
      me.coverUrl = assetUrl(`preset/cover-${coverPreset}.webp`);
    } else if (coverKey !== undefined) {
      me.coverPreset = null;
      me.coverUrl = coverKey ? assetUrl(coverKey) : null;
    } else if (coverPreset === null) {
      me.coverPreset = null;
      me.coverUrl = null;
    }
    me.updatedAt = new Date().toISOString();
    return HttpResponse.json({ user: me });
  }),

  /** The viewer's followees among that member's followers, as the API answers (R20). */
  http.get(`${API}/users/:userId/followers/known`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const userId = param(params.userId);
    const known = mockDb.users.filter(
      (u) => u.id !== viewerId && follows(u.id, userId) && follows(viewerId, u.id),
    );
    return HttpResponse.json({
      items: known.slice(0, 3).map(summaryOf),
      total: userId === viewerId ? 0 : known.length,
    });
  }),

  /** Who asked to follow the signed-in member and still waits (ADR 0025), newest first. */
  http.get(`${API}/users/me/follow-requests/count`, () => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    return HttpResponse.json({
      count: mockDb.followRequests.filter((r) => r.targetId === viewerId).length,
    });
  }),

  http.get(`${API}/users/me/follow-requests`, ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const asking = mockDb.followRequests
      .filter((r) => r.targetId === viewerId)
      .toReversed()
      .flatMap((r) => mockDb.users.filter((u) => u.id === r.requesterId))
      .map((u) => toPublic(u, viewerId));
    return HttpResponse.json(paginate(asking, new URL(request.url)));
  }),

  http.put(`${API}/users/me/private`, () => {
    if (!mockDb.user) return unauthorized();
    mockDb.user.isPrivate = true;
    return HttpResponse.json({ user: mockDb.user });
  }),

  /** Open again: whoever was waiting follows now. */
  http.delete(`${API}/users/me/private`, () => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    mockDb.user.isPrivate = false;
    const waiting = mockDb.followRequests.filter((r) => r.targetId === viewerId);
    for (const r of waiting) {
      mockDb.follows.push({ followerId: r.requesterId, followingId: viewerId });
    }
    mockDb.followRequests = mockDb.followRequests.filter((r) => r.targetId !== viewerId);
    mockDb.user.counts.followers += waiting.length;
    return HttpResponse.json({ user: mockDb.user });
  }),

  /** The answer "yes" to a request. */
  http.put(`${API}/users/:userId/follower`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const userId = param(params.userId);
    const asked = (r: { requesterId: string; targetId: string }) =>
      r.requesterId === userId && r.targetId === viewerId;
    if (!mockDb.followRequests.some(asked)) {
      return apiError(404, 'NOT_FOUND', 'This member is not asking to follow you');
    }
    mockDb.followRequests = mockDb.followRequests.filter((r) => !asked(r));
    mockDb.follows.push({ followerId: userId, followingId: viewerId });
    return noContent();
  }),

  http.delete(`${API}/users/:userId/follower`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const userId = param(params.userId);
    if (!mockDb.users.some((u) => u.id === userId)) return notFound();
    mockDb.follows = mockDb.follows.filter(
      (f) => !(f.followerId === userId && f.followingId === viewerId),
    );
    mockDb.followRequests = mockDb.followRequests.filter(
      (r) => !(r.requesterId === userId && r.targetId === viewerId),
    );
    return noContent();
  }),

  http.get(`${API}/users/:userId/followers`, ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    const followerIds = new Set(
      mockDb.follows.filter((f) => f.followingId === userId).map((f) => f.followerId),
    );
    const users = mockDb.users
      .filter((u) => followerIds.has(u.id))
      .map((u) => toPublic(u, viewer.id));
    return HttpResponse.json(paginate(users, new URL(request.url)));
  }),

  http.get(`${API}/users/:userId/following`, ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    const followingIds = new Set(
      mockDb.follows.filter((f) => f.followerId === userId).map((f) => f.followingId),
    );
    const users = mockDb.users
      .filter((u) => followingIds.has(u.id))
      .map((u) => toPublic(u, viewer.id));
    return HttpResponse.json(paginate(users, new URL(request.url)));
  }),

  http.put(`${API}/users/:userId/follow`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    if (userId === viewer.id) return apiError(400, 'BAD_REQUEST', 'You cannot follow yourself');
    const target = mockDb.users.find((u) => u.id === userId);
    if (!target) return notFound();
    if (follows(viewer.id, userId)) return HttpResponse.json({ following: true, requested: false });
    // A private account is asked first (ADR 0025).
    if (target.isPrivate) {
      if (
        !mockDb.followRequests.some((r) => r.requesterId === viewer.id && r.targetId === userId)
      ) {
        mockDb.followRequests.push({ requesterId: viewer.id, targetId: userId });
      }
      return HttpResponse.json({ following: false, requested: true });
    }
    mockDb.follows.push({ followerId: viewer.id, followingId: userId });
    return HttpResponse.json({ following: true, requested: false });
  }),

  http.delete(`${API}/users/:userId/follow`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    mockDb.follows = mockDb.follows.filter(
      (f) => !(f.followerId === viewer.id && f.followingId === userId),
    );
    mockDb.followRequests = mockDb.followRequests.filter(
      (r) => !(r.requesterId === viewer.id && r.targetId === userId),
    );
    return noContent();
  }),

  http.get(`${API}/users/me/blocked`, ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const members = mockDb.blocks
      .filter((b) => b.blockerId === viewer.id)
      .flatMap((b) => mockDb.users.filter((u) => u.id === b.blockedId).map(summaryOf));
    return HttpResponse.json(paginate(members, new URL(request.url)));
  }),

  http.get(`${API}/users/me/muted`, ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const members = mockDb.mutes
      .filter((m) => m.muterId === viewer.id)
      .flatMap((m) => mockDb.users.filter((u) => u.id === m.mutedId).map(summaryOf));
    return HttpResponse.json(paginate(members, new URL(request.url)));
  }),

  /** Like the API: the follows between the two go with the block. */
  http.put(`${API}/users/:userId/block`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    if (userId === viewer.id) return apiError(400, 'BAD_REQUEST', 'You cannot block yourself');
    if (!mockDb.users.some((u) => u.id === userId)) return notFound();
    if (!mockDb.blocks.some((b) => b.blockerId === viewer.id && b.blockedId === userId)) {
      mockDb.blocks.push({ blockerId: viewer.id, blockedId: userId });
    }
    mockDb.follows = mockDb.follows.filter(
      (f) =>
        !(f.followerId === viewer.id && f.followingId === userId) &&
        !(f.followerId === userId && f.followingId === viewer.id),
    );
    return noContent();
  }),

  http.delete(`${API}/users/:userId/block`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    mockDb.blocks = mockDb.blocks.filter(
      (b) => !(b.blockerId === viewer.id && b.blockedId === userId),
    );
    return noContent();
  }),

  http.put(`${API}/users/:userId/mute`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    if (userId === viewer.id) return apiError(400, 'BAD_REQUEST', 'You cannot mute yourself');
    if (!mockDb.users.some((u) => u.id === userId)) return notFound();
    if (!mockDb.mutes.some((m) => m.muterId === viewer.id && m.mutedId === userId)) {
      mockDb.mutes.push({ muterId: viewer.id, mutedId: userId });
    }
    return noContent();
  }),

  http.delete(`${API}/users/:userId/mute`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const viewer = mockDb.user;
    const userId = param(params.userId);
    mockDb.mutes = mockDb.mutes.filter((m) => !(m.muterId === viewer.id && m.mutedId === userId));
    return noContent();
  }),

  http.post(`${API}/reports`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const body = createReportSchema.parse(await request.json());
    if (
      mockDb.reports.some(
        (r) =>
          r.targetType === body.targetType && r.targetId === body.targetId && r.status === 'open',
      )
    ) {
      return apiError(409, 'CONFLICT', 'You already reported this');
    }
    const report: Report & { reporterId: string } = {
      id: testId('report', mockDb.reports.length + 1),
      reporterId: mockDb.user.id,
      targetType: body.targetType,
      targetId: body.targetId,
      reason: body.reason,
      details: body.details ?? null,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    mockDb.reports.push(report);
    return HttpResponse.json(report, { status: 201 });
  }),
];
