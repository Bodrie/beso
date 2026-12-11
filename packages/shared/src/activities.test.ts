import { activitySchema } from './activities.js';

describe('activitySchema', () => {
  it('describes a followed user liking a post', () => {
    const activity = {
      id: '01a13ed6-d3ec-71cb-b39f-fbc256a293b9',
      type: 'POST_LIKED',
      actor: {
        id: '01a13ed6-d3ec-71cb-b39f-fbc256a293b8',
        username: 'bob',
        name: 'Bob',
        avatarUrl: null,
        ring: null,
      },
      post: { id: '01a13ed6-d3ec-71cb-b39f-fbc256a293b7', excerpt: 'hello world' },
      comment: null,
      targetUser: null,
      createdAt: '2026-10-15T10:00:00.000Z',
    };
    // A line pushed by a server from before games existed has no `game`: it reads as none.
    expect(activitySchema.parse(activity)).toEqual({ ...activity, game: null });
  });

  it('carries the game of a game that others may watch', () => {
    const game = { id: '01a13ed6-d3ec-71cb-b39f-fbc256a293c0', type: 'chess' };
    const parsed = activitySchema.safeParse({
      id: '01a13ed6-d3ec-71cb-b39f-fbc256a293b9',
      type: 'GAME_WON',
      actor: { id: game.id, username: 'bob', name: 'Bob', avatarUrl: null, ring: null },
      post: null,
      comment: null,
      targetUser: null,
      game,
      createdAt: '2026-12-11T10:00:00.000Z',
    });
    expect(parsed.success && parsed.data.game).toEqual(game);
  });

  it('rejects unknown types', () => {
    expect(activitySchema.safeParse({ type: 'DANCED' }).success).toBe(false);
  });
});
