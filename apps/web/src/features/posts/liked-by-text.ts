import type { Post } from '@beso/shared';

/**
 * Who a post's "Liked by" line names and how many more there are: the viewer as "you" when they
 * liked it, then the likers the API picked (people the viewer follows first), two names at most.
 * Null when it would name nobody but the viewer, whose filled heart already says so.
 */
export function likedByParts(
  post: Pick<Post, 'likers' | 'likedByMe' | 'likeCount'>,
): { names: string[]; others: number } | null {
  if (post.likers.length === 0) return null;
  const names = [...(post.likedByMe ? ['you'] : []), ...post.likers.map((user) => user.name)].slice(
    0,
    2,
  );
  return { names, others: Math.max(0, post.likeCount - names.length) };
}

/** "Liked by Bob", "Liked by you and Bob", "Liked by Bob, Carol and 3 others". */
export function likedByText(post: Pick<Post, 'likers' | 'likedByMe' | 'likeCount'>): string | null {
  const parts = likedByParts(post);
  if (!parts) return null;
  const others = parts.others === 1 ? '1 other' : `${parts.others} others`;
  const all = parts.others > 0 ? [...parts.names, others] : parts.names;
  const last = all.at(-1) ?? '';
  return `Liked by ${all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${last}` : last}`;
}
