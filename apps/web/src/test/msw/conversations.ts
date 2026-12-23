import {
  addMembersSchema,
  type Conversation,
  createGroupSchema,
  editMessageSchema,
  GROUP_MAX_MEMBERS,
  type Message,
  messageImageKeysOf,
  messageReactionInputSchema,
  renameGroupSchema,
  type Revision,
  sendMessageSchema,
  setGroupPictureSchema,
  setMemberRoleSchema,
  type SystemLine,
} from '@beso/shared';
import { HttpResponse, http } from 'msw/http';
import { makeMessage, summaryOf, testId } from '../fixtures';
import { API, apiError, unauthorized } from './auth';
import {
  type MockConversation,
  mockDb,
  paginate,
  seedConversation,
  seedDirect,
  toPublic,
} from './db';

const param = (value: string | readonly string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? '';
const byNewest = (a: Message, b: Message) => b.createdAt.localeCompare(a.createdAt);
const notFound = () => apiError(404, 'NOT_FOUND', 'Conversation not found');
const forbidden = () => apiError(403, 'FORBIDDEN', 'Only group admins can do that');
const isAdmin = (row: MockConversation, userId: string) =>
  row.members.some((m) => m.userId === userId && m.role === 'admin');
const personOf = (userId: string) => ({
  id: userId,
  name: mockDb.users.find((u) => u.id === userId)?.name ?? 'Someone',
});

const messagesOf = (conversationId: string) =>
  mockDb.messages.filter((m) => m.conversationId === conversationId).toSorted(byNewest);

/** The row as `viewerId` sees it: member summaries, newest message, their unread count. */
export function conversationFor(viewerId: string, row: MockConversation): Conversation {
  const messages = messagesOf(row.id);
  const mine = row.members.find((m) => m.userId === viewerId);
  const unreadCount = messages.filter(
    (m) =>
      m.kind === 'user' &&
      m.deletedAt === null &&
      m.senderId !== viewerId &&
      (mine?.lastReadAt === null || m.createdAt > (mine?.lastReadAt ?? '')),
  ).length;
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    pictureUrl: row.pictureUrl,
    createdById: row.createdById,
    createdAt: row.createdAt,
    lastMessageAt: messages[0]?.createdAt ?? null,
    members: row.members.flatMap((member) => {
      const user = mockDb.users.find((u) => u.id === member.userId);
      return user
        ? [
            {
              user: summaryOf(user),
              role: member.role,
              joinedAt: member.joinedAt,
              lastReadAt: member.lastReadAt,
            },
          ]
        : [];
    }),
    lastMessage: messages[0] ?? null,
    unreadCount,
    muted: viewerId === mockDb.user?.id && mockDb.mutedConversations.has(row.id),
    pinnedMessageId: row.pinnedMessageId ?? null,
  };
}

export function conversationsFor(viewerId: string): Conversation[] {
  return mockDb.conversations
    .filter((row) => row.members.some((m) => m.userId === viewerId))
    .map((row) => conversationFor(viewerId, row))
    .filter((row) => row.kind === 'group' || row.lastMessage !== null)
    .toSorted((a, b) =>
      (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt),
    );
}

const memberRow = (viewerId: string, conversationId: string): MockConversation | undefined =>
  mockDb.conversations.find(
    (row) => row.id === conversationId && row.members.some((m) => m.userId === viewerId),
  );

/** A voice message as the fake API stores it: the upload's key and the recorder's waveform. */
export type StoredVoice = { key: string; peaks: number[] };

/** The story a message answers, as the API cites it: whole while it shows, a frame afterwards. */
function citedStory(storyId: string): Message['story'] {
  const story = mockDb.stories.find((item) => item.id === storyId);
  if (!story || Date.parse(story.expiresAt) <= Date.now()) return { unavailable: true };
  return {
    id: story.id,
    image: story.image,
    text: story.text,
    background: story.background,
    expiresAt: story.expiresAt,
  };
}

/** Persists a message the way the API does: it also moves the sender's read mark. */
export function storeMessage(
  conversationId: string,
  senderId: string,
  content: string,
  imageKeys: readonly string[] = [],
  postId?: string,
  replyToId?: string,
  voice?: StoredVoice,
  storyId?: string,
): Message {
  const images = imageKeys.map((key) => ({
    url: `http://localhost/api/v1/uploads/${key}`,
    width: 64,
    height: 64,
  }));
  const original = replyToId ? mockDb.messages.find((m) => m.id === replyToId) : undefined;
  const message = makeMessage(conversationId, senderId, content, {
    images,
    voice: voice
      ? {
          url: `http://localhost/api/v1/uploads/${voice.key}`,
          durationMs: mockDb.voiceDurations.get(voice.key) ?? 3000,
          peaks: voice.peaks,
        }
      : null,
    sharedPost: postId ? { id: postId } : null,
    story: storyId ? citedStory(storyId) : null,
    replyTo: original
      ? {
          id: original.id,
          senderId: original.senderId,
          excerpt: original.content,
          attachment:
            original.images.length > 0
              ? 'picture'
              : original.voice
                ? 'voice'
                : original.sharedPost
                  ? 'post'
                  : null,
          deleted: original.deletedAt !== null,
        }
      : null,
    createdAt: new Date().toISOString(),
  });
  mockDb.messages.push(message);
  const member = mockDb.conversations
    .find((row) => row.id === conversationId)
    ?.members.find((m) => m.userId === senderId);
  if (member) member.lastReadAt = message.createdAt;
  return message;
}

/** A line the "server" writes about a membership change or rename; moves nobody's mark. */
export function storeSystemLine(
  conversationId: string,
  actorId: string,
  line: SystemLine,
): Message {
  const message = makeMessage(conversationId, actorId, '', {
    kind: 'system',
    system: line,
    createdAt: new Date().toISOString(),
  });
  mockDb.messages.push(message);
  return message;
}

/** The longest-standing member becomes admin when none is left (the API's `promoteIfNoAdminSql`). */
function promoteIfNoAdmin(row: MockConversation): void {
  if (row.members.some((m) => m.role === 'admin')) return;
  const oldest = row.members.toSorted(
    (a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.userId.localeCompare(b.userId),
  )[0];
  if (oldest) oldest.role = 'admin';
}

/** Moves the viewer's read mark to now when something is unread; returns the mark either way. */
export function markConversationRead(viewerId: string, row: MockConversation): string {
  const member = row.members.find((m) => m.userId === viewerId);
  const latest = messagesOf(row.id)[0];
  if (!member) return new Date().toISOString();
  if (latest && (member.lastReadAt === null || member.lastReadAt < latest.createdAt)) {
    member.lastReadAt = new Date().toISOString();
  }
  return member.lastReadAt ?? new Date().toISOString();
}

export const conversationHandlers = [
  /** `q` keeps the chats whose title or other members match, as the API does (R22). */
  http.get(`${API}/conversations`, ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const viewerId = mockDb.user.id;
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const matches = (row: Conversation) =>
      (row.title ?? '').toLowerCase().includes(q) ||
      row.members.some(
        (member) =>
          member.user.id !== viewerId &&
          (member.user.name.toLowerCase().includes(q) ||
            member.user.username.toLowerCase().includes(q)),
      );
    const rows = conversationsFor(viewerId);
    return HttpResponse.json(paginate(q ? rows.filter(matches) : rows, url));
  }),

  http.put(`${API}/conversations/:id/mute`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    mockDb.mutedConversations.add(row.id);
    return HttpResponse.json(conversationFor(mockDb.user.id, row));
  }),

  http.delete(`${API}/conversations/:id/mute`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    mockDb.mutedConversations.delete(row.id);
    return HttpResponse.json(conversationFor(mockDb.user.id, row));
  }),

  http.post(`${API}/conversations`, async ({ request }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const body = createGroupSchema.parse(await request.json());
    const memberIds = [...new Set(body.memberIds)].filter((id) => id !== me);
    if (memberIds.length === 0) {
      return apiError(400, 'BAD_REQUEST', 'Pick at least one other person', {
        memberIds: 'Pick at least one other person',
      });
    }
    if (memberIds.some((id) => !mockDb.users.some((u) => u.id === id))) {
      return apiError(400, 'BAD_REQUEST', 'Unknown member', {
        memberIds: 'Someone on the list does not exist',
      });
    }
    if (memberIds.length + 1 > GROUP_MAX_MEMBERS) {
      return apiError(400, 'BAD_REQUEST', `A group can have at most ${GROUP_MAX_MEMBERS} members`, {
        memberIds: `A group can have at most ${GROUP_MAX_MEMBERS} members`,
      });
    }
    const row = seedConversation('group', [me, ...memberIds], {
      title: body.title,
      createdById: me,
      createdAt: new Date().toISOString(),
    });
    storeSystemLine(row.id, me, {
      type: 'group_created',
      actor: personOf(me),
      users: [],
      title: body.title,
    });
    return HttpResponse.json(conversationFor(me, row), { status: 201 });
  }),

  http.put(`${API}/conversations/direct/:userId`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const userId = param(params.userId);
    // One's own notes (ADR 0009 amendment 2026-12-22): nobody else is asked.
    if (userId === me) return HttpResponse.json(conversationFor(me, seedDirect(me, me)));
    if (!mockDb.users.some((u) => u.id === userId)) {
      return apiError(404, 'NOT_FOUND', 'User not found');
    }
    // Their own setting (R23) refuses a new chat; one that exists is simply opened.
    const target = mockDb.users.find((u) => u.id === userId);
    const exists = mockDb.conversations.some(
      (row) =>
        row.kind === 'direct' &&
        row.members.some((m) => m.userId === me) &&
        row.members.some((m) => m.userId === userId),
    );
    if (target && !exists && !toPublic(target, me).canMessage) {
      return apiError(403, 'FORBIDDEN', 'This member has limited who can message them');
    }
    return HttpResponse.json(conversationFor(me, seedDirect(me, userId)));
  }),

  http.get(`${API}/conversations/:id`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    return row ? HttpResponse.json(conversationFor(mockDb.user.id, row)) : notFound();
  }),

  http.patch(`${API}/conversations/:id`, async ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (row.kind !== 'group') return apiError(400, 'BAD_REQUEST', 'Only groups have a member list');
    if (!isAdmin(row, me)) return forbidden();
    const body = renameGroupSchema.parse(await request.json());
    if (row.title !== body.title) {
      row.title = body.title;
      storeSystemLine(row.id, me, {
        type: 'renamed',
        actor: personOf(me),
        users: [],
        title: body.title,
      });
    }
    return HttpResponse.json(conversationFor(me, row));
  }),

  http.put(`${API}/conversations/:id/picture`, async ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (row.kind !== 'group') return apiError(400, 'BAD_REQUEST', 'Only groups have a member list');
    if (!isAdmin(row, me)) return forbidden();
    const body = setGroupPictureSchema.parse(await request.json());
    const url = `http://localhost/api/v1/uploads/${body.pictureKey}`;
    if (row.pictureUrl !== url) {
      row.pictureUrl = url;
      storeSystemLine(row.id, me, {
        type: 'picture_changed',
        actor: personOf(me),
        users: [],
        title: null,
      });
    }
    return HttpResponse.json(conversationFor(me, row));
  }),

  http.delete(`${API}/conversations/:id/picture`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (row.kind !== 'group') return apiError(400, 'BAD_REQUEST', 'Only groups have a member list');
    if (!isAdmin(row, me)) return forbidden();
    if (row.pictureUrl !== null) {
      row.pictureUrl = null;
      storeSystemLine(row.id, me, {
        type: 'picture_removed',
        actor: personOf(me),
        users: [],
        title: null,
      });
    }
    return HttpResponse.json(conversationFor(me, row));
  }),

  http.delete(`${API}/conversations/:id/messages/:messageId`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    const message = mockDb.messages.find(
      (m) => m.id === param(params.messageId) && m.conversationId === row.id,
    );
    if (!message) return apiError(404, 'NOT_FOUND', 'Message not found');
    if (message.senderId !== mockDb.user.id) {
      return apiError(403, 'FORBIDDEN', 'Only the sender can delete a message');
    }
    if (message.deletedAt === null) {
      message.deletedAt = new Date().toISOString();
      message.content = '';
      message.images = [];
      message.voice = null;
      message.sharedPost = null;
      message.replyTo = null;
    }
    return HttpResponse.json(message);
  }),

  /** `through` answers everything after the cursor back to that message, as the API does (R24). */
  http.get(`${API}/conversations/:id/messages`, ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    const url = new URL(request.url);
    const through = url.searchParams.get('through');
    if (!through) return HttpResponse.json(paginate(messagesOf(row.id), url));
    const all = messagesOf(row.id);
    const target = all.findIndex((message) => message.id === through);
    if (target === -1) return apiError(404, 'NOT_FOUND', 'Message not found');
    const cursor = url.searchParams.get('cursor');
    const start = cursor ? all.findIndex((message) => message.id === cursor) + 1 : 0;
    return HttpResponse.json({ items: all.slice(start, target + 1), nextCursor: through });
  }),

  /** Members' messages whose text contains the words, newest first (R24). */
  http.get(`${API}/conversations/:id/messages/search`, ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const found = messagesOf(row.id).filter(
      (message) =>
        message.kind === 'user' &&
        message.deletedAt === null &&
        message.content.toLowerCase().includes(q),
    );
    return HttpResponse.json(paginate(found, url));
  }),

  http.get(`${API}/conversations/:id/messages/:messageId`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    const message = row && messagesOf(row.id).find((item) => item.id === param(params.messageId));
    return message ? HttpResponse.json(message) : notFound();
  }),

  /** A group's admins, either side of a direct chat; a line in the thread says who (R24). */
  http.put(`${API}/conversations/:id/messages/:messageId/pin`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (row.kind === 'group' && !isAdmin(row, me)) {
      return apiError(403, 'FORBIDDEN', 'Only group admins can pin a message');
    }
    if (!messagesOf(row.id).some((message) => message.id === param(params.messageId))) {
      return apiError(404, 'NOT_FOUND', 'Message not found');
    }
    if (row.pinnedMessageId !== param(params.messageId)) {
      row.pinnedMessageId = param(params.messageId);
      storeSystemLine(row.id, me, { type: 'pinned', actor: personOf(me), users: [], title: null });
    }
    return HttpResponse.json(conversationFor(me, row));
  }),

  http.delete(`${API}/conversations/:id/pin`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (row.kind === 'group' && !isAdmin(row, me)) {
      return apiError(403, 'FORBIDDEN', 'Only group admins can pin a message');
    }
    if (row.pinnedMessageId) {
      row.pinnedMessageId = null;
      storeSystemLine(row.id, me, {
        type: 'unpinned',
        actor: personOf(me),
        users: [],
        title: null,
      });
    }
    return HttpResponse.json(conversationFor(me, row));
  }),

  http.post(`${API}/conversations/:id/messages`, async ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    const body = sendMessageSchema.parse(await request.json());
    const message = storeMessage(
      row.id,
      mockDb.user.id,
      body.content,
      messageImageKeysOf(body),
      body.postId,
      body.replyToId,
      body.voiceKey ? { key: body.voiceKey, peaks: body.voicePeaks ?? [] } : undefined,
      body.storyId,
    );
    return HttpResponse.json(message, { status: 201 });
  }),

  http.post(`${API}/conversations/:id/read`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    return HttpResponse.json({ readAt: markConversationRead(mockDb.user.id, row) });
  }),

  http.post(`${API}/conversations/:id/members`, async ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    if (row.kind !== 'group') return apiError(400, 'BAD_REQUEST', 'Only groups have a member list');
    const body = addMembersSchema.parse(await request.json());
    const wanted = [...new Set(body.userIds)].filter(
      (userId) => !row.members.some((m) => m.userId === userId),
    );
    if (wanted.some((userId) => !mockDb.users.some((u) => u.id === userId))) {
      return apiError(400, 'BAD_REQUEST', 'Unknown member', {
        userIds: 'Someone on the list does not exist',
      });
    }
    if (row.members.length + wanted.length > GROUP_MAX_MEMBERS) {
      return apiError(400, 'BAD_REQUEST', `A group can have at most ${GROUP_MAX_MEMBERS} members`, {
        userIds: `A group can have at most ${GROUP_MAX_MEMBERS} members`,
      });
    }
    const joinedAt = new Date().toISOString();
    for (const userId of wanted) {
      row.members.push({ userId, role: 'member', joinedAt, lastReadAt: null });
    }
    if (wanted.length > 0) {
      storeSystemLine(row.id, mockDb.user.id, {
        type: 'members_added',
        actor: personOf(mockDb.user.id),
        users: wanted.map(personOf),
        title: null,
      });
    }
    return HttpResponse.json(conversationFor(mockDb.user.id, row));
  }),

  http.delete(`${API}/conversations/:id/members/me`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (row.kind !== 'group') return apiError(400, 'BAD_REQUEST', 'Only groups have a member list');
    row.members = row.members.filter((m) => m.userId !== me);
    if (row.members.length === 0) {
      mockDb.conversations = mockDb.conversations.filter((c) => c.id !== row.id);
      mockDb.messages = mockDb.messages.filter((m) => m.conversationId !== row.id);
    } else {
      promoteIfNoAdmin(row);
      storeSystemLine(row.id, me, {
        type: 'member_left',
        actor: personOf(me),
        users: [],
        title: null,
      });
    }
    return new HttpResponse(null, { status: 204 });
  }),

  http.delete(`${API}/conversations/:id/members/:userId`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (row.kind !== 'group') return apiError(400, 'BAD_REQUEST', 'Only groups have a member list');
    if (!isAdmin(row, me)) return forbidden();
    const userId = param(params.userId);
    if (!row.members.some((m) => m.userId === userId)) {
      return apiError(404, 'NOT_FOUND', 'That person is not in the group');
    }
    row.members = row.members.filter((m) => m.userId !== userId);
    promoteIfNoAdmin(row);
    storeSystemLine(row.id, me, {
      type: 'member_removed',
      actor: personOf(me),
      users: [personOf(userId)],
      title: null,
    });
    return new HttpResponse(null, { status: 204 });
  }),

  http.put(`${API}/conversations/:id/members/:userId/role`, async ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    if (!isAdmin(row, me)) return forbidden();
    const member = row.members.find((m) => m.userId === param(params.userId));
    if (!member) return apiError(404, 'NOT_FOUND', 'That person is not in the group');
    const body = setMemberRoleSchema.parse(await request.json());
    const admins = row.members.filter((m) => m.role === 'admin').length;
    if (body.role === 'member' && member.role === 'admin' && admins <= 1) {
      return apiError(400, 'BAD_REQUEST', 'A group needs at least one admin', {
        role: 'Make someone else an admin first',
      });
    }
    if (member.role !== body.role) {
      member.role = body.role;
      storeSystemLine(row.id, me, {
        type: body.role === 'admin' ? 'admin_added' : 'admin_removed',
        actor: personOf(me),
        users: [personOf(member.userId)],
        title: null,
      });
    }
    return HttpResponse.json(conversationFor(me, row));
  }),

  http.patch(`${API}/conversations/:id/messages/:messageId`, async ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    const message = changeableMessage(row.id, param(params.messageId));
    if (message instanceof HttpResponse) return message;
    if (message.senderId !== mockDb.user.id) {
      return apiError(403, 'FORBIDDEN', 'Only the sender can edit a message');
    }
    const body = editMessageSchema.parse(await request.json());
    if (body.content !== message.content) {
      const revisions = mockDb.messageRevisions.get(message.id) ?? [];
      revisionSeq += 1;
      revisions.unshift({
        id: testId('message', 900 + revisionSeq),
        content: message.content,
        editedAt: new Date().toISOString(),
      });
      mockDb.messageRevisions.set(message.id, revisions);
      message.content = body.content;
      message.editedAt = new Date().toISOString();
    }
    return HttpResponse.json(message);
  }),

  http.get(`${API}/conversations/:id/messages/:messageId/revisions`, ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const row = memberRow(mockDb.user.id, param(params.id));
    if (!row) return notFound();
    const revisions: Revision[] = mockDb.messageRevisions.get(param(params.messageId)) ?? [];
    return HttpResponse.json(paginate(revisions, new URL(request.url)));
  }),

  http.put(`${API}/conversations/:id/messages/:messageId/reaction`, async ({ request, params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    const message = changeableMessage(row.id, param(params.messageId));
    if (message instanceof HttpResponse) return message;
    const body = messageReactionInputSchema.parse(await request.json());
    message.reactions = [
      ...message.reactions.filter((reaction) => reaction.userId !== me),
      { userId: me, type: body.type },
    ];
    return HttpResponse.json(message);
  }),

  http.delete(`${API}/conversations/:id/messages/:messageId/reaction`, ({ params }) => {
    if (!mockDb.user) return unauthorized();
    const me = mockDb.user.id;
    const row = memberRow(me, param(params.id));
    if (!row) return notFound();
    const message = changeableMessage(row.id, param(params.messageId));
    if (message instanceof HttpResponse) return message;
    message.reactions = message.reactions.filter((reaction) => reaction.userId !== me);
    return HttpResponse.json(message);
  }),
];

let revisionSeq = 0;

/** A user's message of the conversation that is not deleted, or the error the API would give. */
function changeableMessage(
  conversationId: string,
  messageId: string,
): Message | ReturnType<typeof apiError> {
  const message = mockDb.messages.find(
    (m) => m.id === messageId && m.conversationId === conversationId,
  );
  if (!message) return apiError(404, 'NOT_FOUND', 'Message not found');
  if (message.kind === 'system') {
    return apiError(400, 'BAD_REQUEST', 'System lines cannot be changed');
  }
  if (message.deletedAt) return apiError(400, 'BAD_REQUEST', 'A deleted message cannot be changed');
  return message;
}
