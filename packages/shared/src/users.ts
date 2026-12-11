import * as z from 'zod/mini';
import { optionalText } from './common.js';
import { tooLong, tooShort } from './messages.js';
import { cursorQuerySchema, paginatedSchema } from './pagination.js';
import { timeZoneSchema } from './time-zone.js';
import { avatarKeySchema, coverKeySchema } from './uploads.js';

export const USERNAME_PATTERN = /^[a-z0-9_]+$/;

// --- input building blocks (normalise, then validate) --------------------
export const usernameSchema = z
  .string()
  .check(
    z.trim(),
    z.toLowerCase(),
    z.minLength(3, tooShort(3, 'Your username')),
    z.maxLength(30, tooLong(30, 'Your username')),
    z.regex(USERNAME_PATTERN, 'A username can only have lowercase letters, digits and underscores'),
  );

export const emailSchema = z.pipe(
  z.string().check(z.trim(), z.toLowerCase(), z.maxLength(254, tooLong(254, 'This email address'))),
  z.email('Enter a valid email address'),
);

export const nameSchema = z
  .string()
  .check(z.trim(), z.minLength(1, 'Enter your name'), z.maxLength(80, tooLong(80, 'Your name')));
export const bioSchema = optionalText(300, 'Your bio');
export const citySchema = optionalText(80, 'Your city');
const WEBSITE_INVALID = 'Enter a web address that starts with http:// or https://';
/** http(s) only: a `javascript:` or `data:` URL must never reach an anchor tag. */
export const websiteSchema = z.pipe(
  optionalText(200, 'Your website address'),
  z.nullable(z.url({ protocol: /^https?$/, hostname: z.regexes.domain, error: WEBSITE_INVALID })),
);

// --- outputs ------------------------------------------------------------
/** The compact user shape embedded in posts, comments, activities, messages and presence. */
/**
 * The ring around a member's avatar (ADR 0021, "Rewards"): their Collector tier, unless they
 * switched it or their badges off. Spelt out here, not taken from `@beso/shared/achievements`,
 * which the main entry must not import.
 */
export const PROFILE_RINGS = ['bronze', 'silver', 'gold', 'platinum'] as const;
export const profileRingSchema = z.enum(PROFILE_RINGS);
export type ProfileRing = z.infer<typeof profileRingSchema>;

export const userSummarySchema = z.object({
  id: z.uuid(),
  username: z.string(),
  name: z.string(),
  avatarUrl: z.nullable(z.string()),
  ring: z.nullable(profileRingSchema),
});
export type UserSummary = z.infer<typeof userSummarySchema>;

export const userCountsSchema = z.object({
  posts: z.int().check(z.nonnegative()),
  followers: z.int().check(z.nonnegative()),
  following: z.int().check(z.nonnegative()),
});

/** What anyone may see about a user. */
export const userPublicSchema = z.extend(userSummarySchema, {
  bio: z.nullable(z.string()),
  city: z.nullable(z.string()),
  website: z.nullable(z.string()),
  coverUrl: z.nullable(z.string()),
  createdAt: z.iso.datetime(),
  counts: userCountsSchema,
  /** The requesting user follows this user. */
  followedByMe: z.boolean(),
  /** This user follows the requesting user. */
  followsMe: z.boolean(),
  /**
   * A private account (ADR 0025): only the member and the followers they accepted read their
   * posts, their badges and their lists of followers and followed. Everyone else gets the
   * header (name, pictures, bio, counts) and may ask to follow.
   */
  isPrivate: z._default(z.boolean(), false),
  /** The viewer asked to follow this private account and the member has not answered yet. */
  requestedByMe: z._default(z.boolean(), false),
  /**
   * The viewer blocked this user / this user blocked the viewer (ADR 0016). Either way the
   * profile comes reduced: no bio, picture, counts or follow flags, just who it is.
   */
  blocked: z.boolean(),
  blockedMe: z.boolean(),
  /** The viewer muted this user: their posts stay out of the viewer's feeds, nothing else changes. */
  muted: z.boolean(),
  /** The post the member shows first on their profile; null across a block. */
  pinnedPostId: z.nullable(z.uuid()),
  /** Up to three badges the member chose to show under their name; empty when badges are off. */
  featuredBadges: z.array(z.string()),
  /**
   * The viewer may start a chat with this member or add them to one (R23): the member's
   * `messagesFrom` as it applies to the viewer. A chat already under way goes on regardless.
   */
  canMessage: z.boolean(),
});
export type UserPublic = z.infer<typeof userPublicSchema>;

/**
 * What a member can be told about, as Settings offers it (R25): each notification type belongs
 * to one (`NOTIFICATION_PHRASES[type].kind`), and a kind switched off writes no row and sends
 * no push.
 */
export const NOTIFICATION_KINDS = [
  'likes',
  'comments',
  'follows',
  'mentions',
  'reposts',
  'badges',
  'polls',
  'games',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Who may start a chat with a member or add them to a group (R23). */
export const MESSAGES_FROM = ['everyone', 'following', 'nobody'] as const;
export type MessagesFrom = (typeof MESSAGES_FROM)[number];

/** Who may invite a member to a game (ADR 0032): anyone, the people they follow, or nobody. */
export const GAME_INVITES_FROM = ['everyone', 'following', 'nobody'] as const;
export type GameInvitesFrom = (typeof GAME_INVITES_FROM)[number];

/**
 * Account-level preferences, stored as JSON on the user row. Unknown keys are dropped and
 * missing ones get their default, so the row can start empty and gain keys over time.
 */
export const userSettingsSchema = z.object({
  /** Floating chat bubbles for messages that arrive while the viewer is elsewhere (ADR 0009). */
  chatBubbles: z._default(z.boolean(), true),
  messageSound: z._default(z.boolean(), false),
  browserNotifications: z._default(z.boolean(), false),
  /** Web push (ADR 0022), for every device of the member that switched it on. */
  pushMessages: z._default(z.boolean(), true),
  /** Likes, comments, replies, reactions, mentions, follows, reposts and quotes. */
  pushSocial: z._default(z.boolean(), true),
  /** Whether a message's words appear in its push notification, or only "New message". */
  pushPreviews: z._default(z.boolean(), true),
  /** Invitations to a game, "your move" and results (ADR 0032). */
  pushGames: z._default(z.boolean(), true),
  /** Others see the member's badges (F2); off hides them from everyone but the member. */
  showAchievements: z._default(z.boolean(), true),
  /** The Collector ring around the member's avatar (ADR 0021, "Rewards"); off removes it. */
  showRing: z._default(z.boolean(), true),
  /** The Getting started card on the home feed was dismissed. */
  hideGettingStarted: z._default(z.boolean(), false),
  /** Who may start a chat with the member: anyone, the people they follow, or nobody (R23). */
  messagesFrom: z._default(z.enum(MESSAGES_FROM), 'everyone'),
  /**
   * Being shown as online, and "Seen" under what the member has read (R23). Each is mutual:
   * whoever hides theirs is not shown the others'.
   */
  showOnline: z._default(z.boolean(), true),
  showSeen: z._default(z.boolean(), true),
  /** Who may invite the member to a game: anyone, the people they follow, or nobody. */
  gameInvites: z._default(z.enum(GAME_INVITES_FROM), 'everyone'),
  /** The kinds of notification the member switched off (R25); a list that does not read is none. */
  // oxlint-disable-next-line promise/valid-params -- zod's catch (a fallback), not a promise's
  notificationsOff: z._default(z.catch(z.array(z.enum(NOTIFICATION_KINDS)), []), []),
  /**
   * The member's IANA time zone (F2b), set by the web from the device when missing: the
   * time-of-day badges and the weekly digest use it, nothing does without it. A name `Intl` no
   * longer knows reads as none rather than spoiling the other settings.
   */
  // oxlint-disable-next-line promise/valid-params -- zod's catch (a fallback), not a promise's
  timeZone: z.catch(z.nullable(timeZoneSchema), null),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;

/** `PATCH /users/me/settings`: any subset of the keys. */
export const updateSettingsSchema = z.object({
  chatBubbles: z.optional(z.boolean()),
  messageSound: z.optional(z.boolean()),
  browserNotifications: z.optional(z.boolean()),
  pushMessages: z.optional(z.boolean()),
  pushSocial: z.optional(z.boolean()),
  pushPreviews: z.optional(z.boolean()),
  pushGames: z.optional(z.boolean()),
  showAchievements: z.optional(z.boolean()),
  showRing: z.optional(z.boolean()),
  hideGettingStarted: z.optional(z.boolean()),
  messagesFrom: z.optional(z.enum(MESSAGES_FROM)),
  showOnline: z.optional(z.boolean()),
  showSeen: z.optional(z.boolean()),
  gameInvites: z.optional(z.enum(GAME_INVITES_FROM)),
  notificationsOff: z.optional(z.array(z.enum(NOTIFICATION_KINDS))),
  timeZone: z.optional(z.nullable(timeZoneSchema)),
});
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

/** The user's own profile (adds private fields). */
/** Admins read the reports queue and act on it (ADR 0016). */
export const USER_ROLES = ['member', 'admin'] as const;
export const userRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof userRoleSchema>;

export const userPrivateSchema = z.extend(userPublicSchema, {
  email: z.string(),
  /** A new address waiting for its confirmation link (Settings → Email). */
  pendingEmail: z.nullable(z.string()),
  role: userRoleSchema,
  settings: userSettingsSchema,
  /** Null until the address was confirmed through the link we mailed; the app is closed until then. */
  emailVerifiedAt: z.nullable(z.iso.datetime()),
  /** The ready-made pictures in use, if any (their URLs are `avatarUrl` and `coverUrl`). */
  avatarPreset: z.nullable(z.string()),
  coverPreset: z.nullable(z.string()),
  /**
   * False for an account made by signing in with Google that has set no password yet
   * (ADR 0028): whatever asks for the password asks such a member to set one first.
   */
  hasPassword: z._default(z.boolean(), true),
  /** The Google account connected to this one, by the address Google vouched for; or none. */
  google: z._default(z.nullable(z.object({ email: z.string() })), null),
  updatedAt: z.iso.datetime(),
});
export type UserPrivate = z.infer<typeof userPrivateSchema>;

/** Returned by every endpoint that yields the caller's own profile (auth + PATCH /users/me). */
export const meResponseSchema = z.object({ user: userPrivateSchema });
export type MeResponse = z.infer<typeof meResponseSchema>;

export const userListSchema = paginatedSchema(userPublicSchema);
export type UserList = z.infer<typeof userListSchema>;

/** How many of a member's followers the viewer follows, and the newest few of them (R20). */
export const KNOWN_FOLLOWERS_SHOWN = 3;
export const knownFollowersSchema = z.object({
  items: z.array(userSummarySchema),
  total: z.number().check(z.int(), z.nonnegative()),
});
export type KnownFollowers = z.infer<typeof knownFollowersSchema>;

/**
 * What `PUT /users/:userId/follow` did (ADR 0025): a follow at once, or, of a private account,
 * a request that waits for its owner. Never both.
 */
export const followStateSchema = z.object({ following: z.boolean(), requested: z.boolean() });
export type FollowState = z.infer<typeof followStateSchema>;

// --- inputs -------------------------------------------------------------
/**
 * No `email`: a new address has to be confirmed before it replaces the old one, and that flow
 * does not exist yet (ADR 0011). An `email` key is dropped like any unknown key.
 */
/** The id of a ready-made picture (`@beso/shared/pictures`); the API checks it exists and is unlocked. */
export const presetIdSchema = z.string().check(z.regex(/^[a-z0-9-]{1,32}$/, 'Unknown picture'));

export const updateProfileSchema = z.object({
  username: z.optional(usernameSchema),
  name: z.optional(nameSchema),
  bio: z.optional(z.nullable(bioSchema)),
  city: z.optional(z.nullable(citySchema)),
  website: z.optional(z.nullable(websiteSchema)),
  /** Keys returned by POST /uploads?kind=avatar|cover; null removes the picture. */
  avatarKey: z.optional(z.nullable(avatarKeySchema)),
  coverKey: z.optional(z.nullable(coverKeySchema)),
  /** A ready-made picture instead of an upload (it replaces one, an upload replaces it). */
  avatarPreset: z.optional(z.nullable(presetIdSchema)),
  coverPreset: z.optional(z.nullable(presetIdSchema)),
});
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;
export type UpdateProfileData = z.output<typeof updateProfileSchema>;

export const USER_SEARCH_MAX_LENGTH = 80;
export const listUsersQuerySchema = z.extend(cursorQuerySchema, {
  q: z.optional(
    z
      .string()
      .check(
        z.trim(),
        z.maxLength(USER_SEARCH_MAX_LENGTH, tooLong(USER_SEARCH_MAX_LENGTH, 'Your search')),
      ),
  ),
});
export type ListUsersQuery = z.output<typeof listUsersQuerySchema>;

export const suggestionsQuerySchema = z.object({
  limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(20)), 5),
});
export type SuggestionsQuery = z.output<typeof suggestionsQuerySchema>;

export const followsQuerySchema = cursorQuerySchema;
