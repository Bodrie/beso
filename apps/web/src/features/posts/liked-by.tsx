import type { Post } from '@beso/shared';
import { Link } from 'react-router';
import { UserAvatar } from '@/components/user-avatar';
import { likedByText } from './liked-by-text';

/**
 * The line under a post's actions that names who liked it, with their faces: "Liked by Bob and
 * 3 others". The whole line opens the list of everyone who did (R19).
 */
export function LikedBy({ post }: { post: Post }) {
  const text = likedByText(post);
  if (!text) return null;
  return (
    <Link
      to={`/p/${post.id}/likes`}
      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 mx-3 mb-2 flex w-fit max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-md px-1 py-1 text-sm focus-visible:ring-2 focus-visible:outline-none"
    >
      <span className="flex shrink-0 -space-x-1.5" aria-hidden="true">
        {post.likers.map((user) => (
          // The faces overlap; the card's colour around each keeps them apart. No Collector
          // ring at this size.
          <UserAvatar
            key={user.id}
            user={{ ...user, ring: null }}
            size="sm"
            className="ring-card size-5 ring-2"
          />
        ))}
      </span>
      <span className="min-w-0">{text}</span>
    </Link>
  );
}
