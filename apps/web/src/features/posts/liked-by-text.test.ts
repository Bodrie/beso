import { bob, carol, summaryOf } from '@/test/fixtures';
import { likedByText } from './liked-by-text';

const post = (likers: number, likeCount: number, likedByMe = false) => ({
  likers: [summaryOf(bob), summaryOf(carol)].slice(0, likers),
  likeCount,
  likedByMe,
});

describe('likedByText', () => {
  it('names the likers it was given, then counts the rest', () => {
    expect(likedByText(post(1, 1))).toBe('Liked by Bob Brown');
    expect(likedByText(post(2, 2))).toBe('Liked by Bob Brown and Carol Clark');
    expect(likedByText(post(1, 2))).toBe('Liked by Bob Brown and 1 other');
    expect(likedByText(post(2, 7))).toBe('Liked by Bob Brown, Carol Clark and 5 others');
  });

  it('puts the viewer first as "you", two names at most', () => {
    expect(likedByText(post(1, 2, true))).toBe('Liked by you and Bob Brown');
    expect(likedByText(post(2, 9, true))).toBe('Liked by you, Bob Brown and 7 others');
  });

  it('says nothing when it would name nobody but the viewer', () => {
    expect(likedByText(post(0, 0))).toBeNull();
    expect(likedByText(post(0, 1, true))).toBeNull();
    // Likers the API left out (blocked, muted) are not counted as named people.
    expect(likedByText(post(0, 4))).toBeNull();
  });
});
