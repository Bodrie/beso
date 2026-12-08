import { z } from 'zod';
import { optionalText } from './common.js';
import { tooLong, tooShort } from './messages.js';
import { cursorQuerySchema, paginatedSchema } from './pagination.js';
import { timeZoneSchema } from './time-zone.js';
import { avatarKeySchema, coverKeySchema } from './uploads.js';

export const USERNAME_PATTERN = /^[a-z0-9_]+$/;

// --- input building blocks (normalise, then validate) --------------------
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, tooShort(3, 'Your username'))
  .max(30, tooLong(30, 'Your username'))
  .regex(USERNAME_PATTERN, 'A username can only have lowercase letters, digits and underscores');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, tooLong(254, 'This email address'))
  .pipe(z.email('Enter a valid email address'));

export const nameSchema = z
  .string()
  .trim()
  .min(1, 'Enter your name')
  .max(80, tooLong(80, 'Your name'));
export const bioSchema = optionalText(300, 'Your bio');
export const citySchema = optionalText(80, 'Your city');
const WEBSITE_INVALID = 'Enter a web address that starts with http:// or https://';
/** http(s) only: a `javascript:` or `data:` URL must never reach an anchor tag. */
export const websiteSchema = optionalText(200, 'Your website address').pipe(
  z.url({ protocol: /^https?$/, hostname: z.regexes.domain, error: WEBSITE_INVALID }).nullable(),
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
  avatarUrl: z.string().nullable(),
  ring: profileRingSchema.nullable(),
});
export type UserSummary = z.infer<typeof userSummarySchema>;

export const userCountsSchema = z.object({
  posts: z.int().nonnegative(),
  followers: z.int().nonnegative(),
  following: z.int().nonnegative(),
});

/** What anyone may see about a user. */
export const userPublicSchema = userSummarySchema.extend({
  bio: z.string().nullable(),
  city: z.string().nullable(),
  website: z.string().nullable(),
  coverUrl: z.string().nullable(),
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
  isPrivate: z.boolean().default(false),
  /** The viewer asked to follow this private account and the member has not answered yet. */
  requestedByMe: z.boolean().default(false),
  /**
   * The viewer blocked this user / this user blocked the viewer (ADR 0016). Either way the
   * profile comes reduced: no bio, picture, counts or follow flags, just who it is.
   */
  blocked: z.boolean(),
  blockedMe: z.boolean(),
  /** The viewer muted this user: their posts stay out of the viewer's feeds, nothing else changes. */
  muted: z.boolean(),
  /** The post the member shows first on their profile; null across a block. */
  pinnedPostId: z.uuid().nullable(),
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
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Who may start a chat with a member or add them to a group (R23). */
export const MESSAGES_FROM = ['everyone', 'following', 'nobody'] as const;
export type MessagesFrom = (typeof MESSAGES_FROM)[number];

/**
 * Account-level preferences, stored as JSON on the user row. Unknown keys are dropped and
 * missing ones get their default, so the row can start empty and gain keys over time.
 */
export const userSettingsSchema = z.object({
  /** Floating chat bubbles for messages that arrive while the viewer is elsewhere (ADR 0009). */
  chatBubbles: z.boolean().default(true),
  messageSound: z.boolean().default(false),
  browserNotifications: z.boolean().default(false),
  /** Web push (ADR 0022), for every device of the member that switched it on. */
  pushMessages: z.boolean().default(true),
  /** Likes, comments, replies, reactions, mentions, follows, reposts and quotes. */
  pushSocial: z.boolean().default(true),
  /** Whether a message's words appear in its push notification, or only "New message". */
  pushPreviews: z.boolean().default(true),
  /** Others see the member's badges (F2); off hides them from everyone but the member. */
  showAchievements: z.boolean().default(true),
  /** The Collector ring around the member's avatar (ADR 0021, "Rewards"); off removes it. */
  showRing: z.boolean().default(true),
  /** The Getting started card on the home feed was dismissed. */
  hideGettingStarted: z.boolean().default(false),
  /** Who may start a chat with the member: anyone, the people they follow, or nobody (R23). */
  messagesFrom: z.enum(MESSAGES_FROM).default('everyone'),
  /**
   * Being shown as online, and "Seen" under what the member has read (R23). Each is mutual:
   * whoever hides theirs is not shown the others'.
   */
  showOnline: z.boolean().default(true),
  showSeen: z.boolean().default(true),
  /** The kinds of notification the member switched off (R25); a list that does not read is none. */
  notificationsOff: z.array(z.enum(NOTIFICATION_KINDS)).catch([]).default([]),
  /**
   * The member's IANA time zone (F2b), set by the web from the device when missing: the
   * time-of-day badges and the weekly digest use it, nothing does without it. A name `Intl` no
   * longer knows reads as none rather than spoiling the other settings.
   */
  timeZone: timeZoneSchema.nullable().catch(null),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;

/** `PATCH /users/me/settings`: any subset of the keys. */
export const updateSettingsSchema = z.object({
  chatBubbles: z.boolean().optional(),
  messageSound: z.boolean().optional(),
  browserNotifications: z.boolean().optional(),
  pushMessages: z.boolean().optional(),
  pushSocial: z.boolean().optional(),
  pushPreviews: z.boolean().optional(),
  showAchievements: z.boolean().optional(),
  showRing: z.boolean().optional(),
  hideGettingStarted: z.boolean().optional(),
  messagesFrom: z.enum(MESSAGES_FROM).optional(),
  showOnline: z.boolean().optional(),
  showSeen: z.boolean().optional(),
  notificationsOff: z.array(z.enum(NOTIFICATION_KINDS)).optional(),
  timeZone: timeZoneSchema.nullable().optional(),
});
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

/** The user's own profile (adds private fields). */
/** Admins read the reports queue and act on it (ADR 0016). */
export const USER_ROLES = ['member', 'admin'] as const;
export const userRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof userRoleSchema>;

export const userPrivateSchema = userPublicSchema.extend({
  email: z.string(),
  /** A new address waiting for its confirmation link (Settings → Email). */
  pendingEmail: z.string().nullable(),
  role: userRoleSchema,
  settings: userSettingsSchema,
  /** Null until the address was confirmed through the link we mailed; the app is closed until then. */
  emailVerifiedAt: z.iso.datetime().nullable(),
  /** The ready-made pictures in use, if any (their URLs are `avatarUrl` and `coverUrl`). */
  avatarPreset: z.string().nullable(),
  coverPreset: z.string().nullable(),
  /**
   * False for an account made by signing in with Google that has set no password yet
   * (ADR 0028): whatever asks for the password asks such a member to set one first.
   */
  hasPassword: z.boolean().default(true),
  /** The Google account connected to this one, by the address Google vouched for; or none. */
  google: z.object({ email: z.string() }).nullable().default(null),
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
  total: z.number().int().nonnegative(),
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
export const presetIdSchema = z.string().regex(/^[a-z0-9-]{1,32}$/, 'Unknown picture');

export const updateProfileSchema = z.object({
  username: usernameSchema.optional(),
  name: nameSchema.optional(),
  bio: bioSchema.nullable().optional(),
  city: citySchema.nullable().optional(),
  website: websiteSchema.nullable().optional(),
  /** Keys returned by POST /uploads?kind=avatar|cover; null removes the picture. */
  avatarKey: avatarKeySchema.nullable().optional(),
  coverKey: coverKeySchema.nullable().optional(),
  /** A ready-made picture instead of an upload (it replaces one, an upload replaces it). */
  avatarPreset: presetIdSchema.nullable().optional(),
  coverPreset: presetIdSchema.nullable().optional(),
});
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;
export type UpdateProfileData = z.output<typeof updateProfileSchema>;

export const USER_SEARCH_MAX_LENGTH = 80;
export const listUsersQuerySchema = cursorQuerySchema.extend({
  q: z
    .string()
    .trim()
    .max(USER_SEARCH_MAX_LENGTH, tooLong(USER_SEARCH_MAX_LENGTH, 'Your search'))
    .optional(),
});
export type ListUsersQuery = z.output<typeof listUsersQuerySchema>;

export const suggestionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(5),
});
export type SuggestionsQuery = z.output<typeof suggestionsQuerySchema>;

export const followsQuerySchema = cursorQuerySchema;
