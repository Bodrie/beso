import type { CommentSort, ExploreSort } from '@beso/shared';

/**
 * Query key factory. Every key starts with its feature so invalidation can be scoped,
 * and `endSession` can drop everything except `me`. Post and user lists share the
 * `[feature, 'list']` prefix so cache updates (likes, follows, deletes) reach every list.
 */
export const queryKeys = {
  me: ['me'] as const,
  auth: {
    /** The member's signed-in devices (Settings → Sessions). */
    sessions: ['auth', 'sessions'] as const,
  },
  users: {
    all: ['users'] as const,
    profiles: ['users', 'profile'] as const,
    profile: (username: string) => ['users', 'profile', username] as const,
    lists: ['users', 'list'] as const,
    followers: (userId: string) => ['users', 'list', 'followers', userId] as const,
    following: (userId: string) => ['users', 'list', 'following', userId] as const,
    search: (q: string) => ['users', 'list', 'search', q] as const,
    /** Who liked a post and who reposted it (R19): lists of people, so follows reach them. */
    postLikes: (postId: string) => ['users', 'list', 'post-likes', postId] as const,
    postReposts: (postId: string) => ['users', 'list', 'post-reposts', postId] as const,
    /**
     * Who asked to follow the viewer's private account (ADR 0025): a list of people like the
     * others, and beside it how many there are.
     */
    followRequests: ['users', 'list', 'follow-requests'] as const,
    followRequestCount: ['users', 'follow-request-count'] as const,
    /** Which of a member's followers the viewer follows (R20); prefix `known`. */
    known: ['users', 'known'] as const,
    knownFollowers: (userId: string) => ['users', 'known', userId] as const,
    /** A flat `{ items }` list, deliberately outside `lists` (which hold infinite pages). */
    suggestions: ['users', 'suggestions'] as const,
    /** Flat search results behind the @mention autocomplete (also outside `lists`). */
    mentions: (q: string) => ['users', 'mentions', q] as const,
  },
  posts: {
    lists: ['posts', 'list'] as const,
    feed: ['posts', 'list', 'feed'] as const,
    /** `true` while the feed on screen is known to be behind (R21); not a list. */
    fresh: ['posts', 'fresh'] as const,
    byUser: (userId: string) => ['posts', 'list', 'user', userId] as const,
    byTag: (tag: string) => ['posts', 'list', 'tag', tag] as const,
    search: (q: string) => ['posts', 'list', 'search', q] as const,
    /** Everyone's posts (F1), newest first or the most popular of the week. */
    explore: (sort: ExploreSort) => ['posts', 'list', 'explore', sort] as const,
    /** The viewer's saved posts, newest save first; under the lists prefix like every post list. */
    bookmarks: ['posts', 'list', 'bookmarks'] as const,
    /** The posts that quote one post (R19). */
    quotes: (postId: string) => ['posts', 'list', 'quotes', postId] as const,
    /** One post as a one-item list, so every cache helper (likes, edits, deletes) reaches it. */
    detail: (postId: string) => ['posts', 'list', 'detail', postId] as const,
  },
  tags: {
    all: ['tags'] as const,
    trending: ['tags', 'trending'] as const,
    /** The `#` autocomplete's answers for one prefix. */
    suggest: (q: string) => ['tags', 'suggest', q] as const,
  },
  comments: {
    all: ['comments'] as const,
    /** Prefix for every sort order of one post's comments. */
    ofPost: (postId: string) => ['comments', postId] as const,
    forPost: (postId: string, sort: CommentSort) => ['comments', postId, sort] as const,
    /** A comment fetched alone for a permalink that points past the loaded pages. */
    single: (commentId: string) => ['comments', 'single', commentId] as const,
    /** Prefix for every thread of replies (a reaction or edit may concern any of them). */
    allReplies: ['comments', 'replies'] as const,
    replies: (commentId: string) => ['comments', 'replies', commentId] as const,
  },
  revisions: {
    post: (postId: string) => ['revisions', 'post', postId] as const,
    comment: (commentId: string) => ['revisions', 'comment', commentId] as const,
    message: (messageId: string) => ['revisions', 'message', messageId] as const,
  },
  activities: {
    all: ['activities'] as const,
    list: ['activities', 'list'] as const,
  },
  admin: {
    all: ['admin'] as const,
    reports: (status: string) => ['admin', 'reports', status] as const,
  },
  moderation: {
    all: ['moderation'] as const,
    blocked: ['moderation', 'blocked'] as const,
    muted: ['moderation', 'muted'] as const,
  },
  invites: {
    /** The member's own invite link (F1). */
    mine: ['invites', 'mine'] as const,
    /** Who a `/join/<code>` link is from. */
    lookup: (code: string) => ['invites', 'lookup', code] as const,
  },
  achievements: {
    all: ['achievements'] as const,
    /** The member's own badges with the progress of every series (F2). */
    mine: ['achievements', 'mine'] as const,
    /** What a member earned, as everyone else sees it. */
    user: (userId: string) => ['achievements', 'user', userId] as const,
    /** Holders per badge, for "12 % of members have this". */
    stats: ['achievements', 'stats'] as const,
  },
  push: {
    /** `{ publicKey }`: whether the server has web push switched on (ADR 0022). */
    config: ['push', 'config'] as const,
  },
  notifications: {
    all: ['notifications'] as const,
    list: ['notifications', 'list'] as const,
    /** `{ count }` of the unread ones: the bell, the nav badge and the tab title. */
    unread: ['notifications', 'unread'] as const,
  },
  /** Which other ways in the server offers (ADR 0028); the same for everybody. */
  authProviders: ['auth-providers'] as const,
  /** The member's passkeys, as Settings lists them (ADR 0027). */
  passkeys: ['passkeys'] as const,
  /** Stories (ADR 0026): the row above the feed, one member's, and who opened one. */
  stories: {
    all: ['stories'] as const,
    feed: ['stories', 'feed'] as const,
    byUser: (userId: string) => ['stories', 'user', userId] as const,
    viewers: (storyId: string) => ['stories', 'viewers', storyId] as const,
  },
  /** Games (ADR 0032): the member's own lists, the games to watch, and one game. */
  games: {
    all: ['games'] as const,
    lists: ['games', 'list'] as const,
    open: ['games', 'list', 'open'] as const,
    finished: ['games', 'list', 'finished'] as const,
    watch: ['games', 'list', 'watch'] as const,
    detail: (gameId: string) => ['games', 'detail', gameId] as const,
  },
  conversations: {
    all: ['conversations'] as const,
    list: ['conversations', 'list'] as const,
    /** What a search of the chats found (R22): read when asked, not kept by pushes. */
    searches: ['conversations', 'search'] as const,
    search: (q: string) => ['conversations', 'search', q] as const,
    details: ['conversations', 'detail'] as const,
    detail: (id: string) => ['conversations', 'detail', id] as const,
    /** Prefix of every loaded thread. */
    threads: ['conversations', 'messages'] as const,
    messages: (id: string) => ['conversations', 'messages', id] as const,
    /** One message fetched alone (R24: a pinned message the thread has not loaded). */
    message: (id: string, messageId: string) =>
      ['conversations', 'message', id, messageId] as const,
    /** What a search inside one chat found (R24). */
    messageSearch: (id: string, q: string) => ['conversations', 'message-search', id, q] as const,
  },
};
