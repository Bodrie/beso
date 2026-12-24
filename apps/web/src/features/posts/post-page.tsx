import { type CommentSort, type Post, commentSortSchema, uuidSchema } from '@beso/shared';
import { FileXIcon } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { EmptyState, ErrorState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { NotFoundPage } from '@/features/not-found/not-found-page';
import { isApiClientError } from '@/lib/api/client';
import { flattenPages } from '@/lib/infinite';
import { usePageTitle } from '@/lib/use-page-title';
import { likedByParts } from './liked-by-text';
import { PostCard } from './post-card';
import { PostSkeleton } from './post-skeleton';
import { usePost } from './use-posts';

/** `/p/:postId`: one post with its comments open. `?sort=` and `?comment=` survive in the URL. */
export function PostPage() {
  const params = useParams();
  const parsed = uuidSchema.safeParse(params.postId ?? '');
  return parsed.success ? <PostDetail postId={parsed.data} /> : <NotFoundPage />;
}

function PostDetail({ postId }: { postId: string }) {
  const query = usePost(postId);
  const [search, setSearch] = useSearchParams();
  const sortInUrl = commentSortSchema.safeParse(search.get('sort'));
  const sort = sortInUrl.success ? sortInUrl.data : 'newest';
  const highlight = search.get('comment');
  const post = flattenPages(query.data)[0];
  usePageTitle(post ? `Post by ${post.author.name}` : 'Post');

  const setSort = (next: CommentSort) =>
    setSearch(
      (previous) => {
        if (next === 'newest') previous.delete('sort');
        else previous.set('sort', next);
        return previous;
      },
      { replace: true },
    );

  if (query.isPending) return <PostSkeleton />;
  if (query.isError && !(isApiClientError(query.error) && query.error.status === 404)) {
    return <ErrorState message="Could not load this post." onRetry={() => void query.refetch()} />;
  }
  if (!post) return <PostGone />;

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Post by {post.author.name}</h1>
      <PostCard
        post={post}
        expanded
        commentSort={sort}
        onCommentSortChange={setSort}
        highlightCommentId={highlight}
        summary={<PostCounts post={post} />}
      />
    </div>
  );
}

/**
 * How many liked and reposted it, each the way to who did (R19): the lists under
 * `/p/:postId/`. Nothing while both are zero. Reposts count quotes too, as on the button.
 */
function PostCounts({ post }: { post: Post }) {
  // Once the card's "Liked by" line names people, it is the way to the likes; not said twice.
  const likes = likedByParts(post) ? 0 : post.likeCount;
  if (likes === 0 && post.repostCount === 0) return null;
  const count = (value: number, one: string, list: string) =>
    value > 0 ? (
      <Link to={`/p/${post.id}/${list}`} className="hover:underline">
        <strong className="text-foreground tabular-nums">{value}</strong>{' '}
        {value === 1 ? one : `${one}s`}
      </Link>
    ) : null;
  return (
    <p className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 px-5 pt-3 text-sm">
      {count(likes, 'like', 'likes')}
      {count(post.repostCount, 'repost', 'reposts')}
    </p>
  );
}

export function PostGone() {
  usePageTitle('Post not found');
  return (
    <EmptyState
      icon={FileXIcon}
      title="This post is gone"
      description="It was deleted, or the link never pointed anywhere."
      action={
        <Button asChild>
          <Link to="/">Back to home</Link>
        </Button>
      }
    />
  );
}
