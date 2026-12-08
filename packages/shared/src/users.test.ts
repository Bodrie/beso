import {
  emailSchema,
  followStateSchema,
  listUsersQuerySchema,
  updateProfileSchema,
  userPublicSchema,
  usernameSchema,
  websiteSchema,
} from './users.js';

describe('private accounts (ADR 0025)', () => {
  const profile = {
    id: '01a13ed6-d3ec-71cb-b39f-fbc256a293b9',
    username: 'dana',
    name: 'Dana',
    avatarUrl: null,
    ring: null,
    bio: null,
    city: null,
    website: null,
    coverUrl: null,
    createdAt: '2026-10-15T10:00:00.000Z',
    counts: { posts: 2, followers: 1, following: 1 },
    followedByMe: false,
    followsMe: false,
    blocked: false,
    blockedMe: false,
    muted: false,
    pinnedPostId: null,
    featuredBadges: [],
    canMessage: true,
  };

  it('reads a profile from an API older than the flags as open and not asked', () => {
    expect(userPublicSchema.parse(profile)).toMatchObject({
      isPrivate: false,
      requestedByMe: false,
    });
    expect(
      userPublicSchema.parse({ ...profile, isPrivate: true, requestedByMe: true }),
    ).toMatchObject({ isPrivate: true, requestedByMe: true });
  });

  it('answers a follow with which of the two it was', () => {
    expect(followStateSchema.parse({ following: false, requested: true })).toEqual({
      following: false,
      requested: true,
    });
    expect(followStateSchema.safeParse({ following: true }).success).toBe(false);
  });
});

describe('usernameSchema', () => {
  it('normalises to lowercase and trims', () => {
    expect(usernameSchema.parse('  Alice_01 ')).toBe('alice_01');
  });

  it('rejects spaces, symbols and short names', () => {
    for (const bad of ['al', 'alice smith', 'alice!', 'a'.repeat(31)]) {
      expect(usernameSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('emailSchema', () => {
  it('trims and lowercases before validating', () => {
    expect(emailSchema.parse('  Alice@Example.COM ')).toBe('alice@example.com');
  });

  it('rejects malformed addresses', () => {
    expect(emailSchema.safeParse('not-an-email').success).toBe(false);
  });
});

describe('updateProfileSchema', () => {
  it('accepts partial updates and explicit nulls', () => {
    expect(updateProfileSchema.parse({ bio: null, city: ' Sofia ' })).toEqual({
      bio: null,
      city: 'Sofia',
    });
  });

  it('rejects invalid websites and dangerous schemes', () => {
    expect(updateProfileSchema.safeParse({ website: 'not a url' }).success).toBe(false);
    expect(websiteSchema.safeParse('javascript:alert(1)').success).toBe(false);
    expect(websiteSchema.safeParse('data:text/html,hi').success).toBe(false);
    expect(websiteSchema.parse(' https://example.com ')).toBe('https://example.com');
  });

  it('turns empty optional text into null', () => {
    expect(updateProfileSchema.parse({ bio: '', city: '  ', website: '' })).toEqual({
      bio: null,
      city: null,
      website: null,
    });
  });

  it('only accepts picture keys of the matching kind', () => {
    const avatar = 'avatar/01a13ed6-d3ec-71cb-b39f-fbc256a293b9.webp';
    expect(updateProfileSchema.safeParse({ avatarKey: avatar }).success).toBe(true);
    expect(updateProfileSchema.safeParse({ coverKey: avatar }).success).toBe(false);
  });

  it('never carries an email address (a new one must be confirmed first)', () => {
    expect(updateProfileSchema.parse({ name: 'Alice', email: 'someone@example.com' })).toEqual({
      name: 'Alice',
    });
  });
});

describe('listUsersQuerySchema', () => {
  it('coerces and defaults query parameters', () => {
    expect(listUsersQuerySchema.parse({ limit: '10' })).toEqual({ limit: 10 });
    expect(listUsersQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(listUsersQuerySchema.safeParse({ limit: '500' }).success).toBe(false);
  });
});
