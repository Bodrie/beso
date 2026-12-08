import {
  type UserPrivate,
  type UserPublic,
  type UserSettings,
  type UserSummary,
  userSettingsSchema,
} from '@beso/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { toRing } from './ring.js';

/** The compact shape embedded in posts, comments, activities, messages and presence. */
export const userSummarySelect = {
  id: true,
  username: true,
  name: true,
  avatarKey: true,
  avatarPreset: true,
  ring: true,
} satisfies Prisma.UserSelect;

export type UserSummaryRow = Prisma.UserGetPayload<{ select: typeof userSummarySelect }>;

/**
 * An uploaded picture, else a ready-made one (`/uploads/preset/`, served from the API's image),
 * else none; the stored preset id was checked against the catalogue when it was picked.
 */
export function pictureUrl(
  assetsBase: string,
  kind: 'avatar' | 'cover',
  key: string | null,
  preset: string | null,
): string | null {
  if (key !== null) return `${assetsBase}/${key}`;
  return preset === null ? null : `${assetsBase}/preset/${kind}-${preset}.webp`;
}

export function toUserSummary(row: UserSummaryRow, assetsBase: string): UserSummary {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    avatarUrl: pictureUrl(assetsBase, 'avatar', row.avatarKey, row.avatarPreset),
    ring: toRing(row.ring),
  };
}

/** Public profile fields plus counts and the two follow flags relative to the viewer. */
export function userPublicSelect(viewerId: string) {
  return {
    ...userSummarySelect,
    bio: true,
    city: true,
    website: true,
    coverKey: true,
    coverPreset: true,
    createdAt: true,
    suspendedAt: true,
    pinnedPostId: true,
    featuredBadges: true,
    isPrivate: true,
    // For `showAchievements`, which hides the featured badges too.
    settings: true,
    _count: { select: { posts: true, followers: true, following: true } },
    // viewer → this user
    followers: { where: { followerId: viewerId }, select: { followerId: true } },
    // this user → viewer
    following: { where: { followeeId: viewerId }, select: { followeeId: true } },
    // the viewer's request to follow this user, while it waits (ADR 0025)
    followRequestedBy: { where: { requesterId: viewerId }, select: { requesterId: true } },
  } satisfies Prisma.UserSelect;
}

export function userPrivateSelect(viewerId: string) {
  return {
    ...userPublicSelect(viewerId),
    email: true,
    pendingEmail: true,
    emailVerifiedAt: true,
    role: true,
    settings: true,
    updatedAt: true,
    // Only whether there is one leaves the mapper (ADR 0028).
    passwordHash: true,
    identities: { select: { provider: true, email: true } },
  } satisfies Prisma.UserSelect;
}

export type UserPublicRow = Prisma.UserGetPayload<{ select: ReturnType<typeof userPublicSelect> }>;
export type UserPrivateRow = Prisma.UserGetPayload<{
  select: ReturnType<typeof userPrivateSelect>;
}>;

/** The block and mute flags of a profile relative to the viewer (ADR 0016). */
export type Relationship = { blocked: boolean; blockedMe: boolean; muted: boolean };
const NO_RELATIONSHIP: Relationship = { blocked: false, blockedMe: false, muted: false };

/**
 * `viewerId` is whom the row was selected for (`userPublicSelect`). A private account the viewer
 * does not follow keeps its header (ADR 0025); what leads under it (the pinned post, the badges
 * shown by the name) is left out.
 */
export function toUserPublic(
  row: UserPublicRow,
  assetsBase: string,
  viewerId: string,
  relationship: Relationship = NO_RELATIONSHIP,
): UserPublic {
  const settings = toUserSettings(row.settings);
  const closed = row.isPrivate && row.id !== viewerId && row.followers.length === 0;
  return {
    ...toUserSummary(row, assetsBase),
    bio: row.bio,
    city: row.city,
    website: row.website,
    coverUrl: pictureUrl(assetsBase, 'cover', row.coverKey, row.coverPreset),
    createdAt: row.createdAt.toISOString(),
    counts: {
      posts: row._count.posts,
      followers: row._count.followers,
      following: row._count.following,
    },
    followedByMe: row.followers.length > 0,
    followsMe: row.following.length > 0,
    isPrivate: row.isPrivate,
    requestedByMe: row.followRequestedBy.length > 0,
    ...relationship,
    pinnedPostId: closed ? null : row.pinnedPostId,
    featuredBadges: settings.showAchievements && !closed ? row.featuredBadges : [],
    // Their rule, read for this viewer (R23): `following` is "this user follows the viewer".
    canMessage:
      !relationship.blocked &&
      !relationship.blockedMe &&
      (settings.messagesFrom === 'everyone' ||
        (settings.messagesFrom === 'following' && row.following.length > 0)),
  };
}

/** What either side of a block gets of the other: who it is and the flags, nothing more. */
export function toBlockedUserPublic(
  row: UserPublicRow,
  assetsBase: string,
  relationship: Relationship,
): UserPublic {
  return {
    ...toUserSummary(row, assetsBase),
    bio: null,
    city: null,
    website: null,
    coverUrl: null,
    createdAt: row.createdAt.toISOString(),
    counts: { posts: 0, followers: 0, following: 0 },
    followedByMe: false,
    followsMe: false,
    isPrivate: row.isPrivate,
    requestedByMe: false,
    ...relationship,
    pinnedPostId: null,
    featuredBadges: [],
    canMessage: false,
  };
}

/**
 * Whether a stored preference that is on by default was switched off, read straight from the
 * JSON: for places that ask it of many rows at once (every member of every listed chat), where
 * parsing the whole settings object each time would be the larger part of the work.
 */
export function switchedOff(stored: unknown, key: 'showOnline' | 'showSeen'): boolean {
  if (typeof stored !== 'object' || stored === null) return false;
  const value: unknown = Reflect.get(stored, key);
  return value === false;
}

/** The stored JSON with defaults applied; anything unreadable falls back to the defaults. */
export function toUserSettings(stored: unknown): UserSettings {
  const parsed = userSettingsSchema.safeParse(stored ?? {});
  return parsed.success ? parsed.data : userSettingsSchema.parse({});
}

/** The connected Google account, by the address Google vouched for when it was connected. */
function googleOf(row: UserPrivateRow): UserPrivate['google'] {
  const identity = row.identities.find((item) => item.provider === 'google');
  return identity ? { email: identity.email } : null;
}

export function toUserPrivate(row: UserPrivateRow, assetsBase: string): UserPrivate {
  return {
    ...toUserPublic(row, assetsBase, row.id),
    email: row.email,
    pendingEmail: row.pendingEmail,
    emailVerifiedAt: row.emailVerifiedAt ? row.emailVerifiedAt.toISOString() : null,
    avatarPreset: row.avatarPreset,
    coverPreset: row.coverPreset,
    hasPassword: row.passwordHash !== null,
    google: googleOf(row),
    role: row.role,
    settings: toUserSettings(row.settings),
    updatedAt: row.updatedAt.toISOString(),
  };
}
