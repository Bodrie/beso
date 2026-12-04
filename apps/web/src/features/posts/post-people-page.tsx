import { type Post, uuidSchema } from '@beso/shared';
import { Link, useParams } from 'react-router';
import { ErrorState } from '@/components/empty-state';
import { NavTabs } from '@/components/nav-tabs';
import { useCurrentUser } from '@/features/auth/current-user';
import { NotFoundPage } from '@/features/not-found/not-found-page';
import { UserList, UserListSkeleton } from '@/features/users/user-list';
import { isApiClientError } from '@/lib/api/client';
import { flattenPages } from '@/lib/infinite';
import { usePageTitle } from '@/lib/use-page-title';
import { PostList } from './post-list';
import { PostGone } from './post-page';
import { usePostLikes, usePostQuotes, usePostReposts } from './use-post-people';
import { usePost } from './use-posts';

const LISTS = {
  likes: { title: 'Likes', intro: 'People who liked' },
  reposts: { title: 'Reposts', intro: 'People who reposted' },
  quotes: { title: 'Quotes', intro: 'Posts that quote' },
} as const;
type ListName = keyof typeof LISTS;

const isListName = (value: string | undefined): value is ListName =>
  value !== undefined && Object.hasOwn(LISTS, value);

/**
 * `/p/:postId/likes`, `/reposts` and `/quotes` (R19): who liked a post, who reposted it and the
 * posts that quote it, as tabs under the post. Anyone who can open the post reads them.
 */
export function PostPeoplePage() {
  const params = useParams();
  const parsed = uuidSchema.safeParse(params.postId ?? '');
  return parsed.success && isListName(params.list) ? (
    <PostPeople postId={parsed.data} list={params.list} />
  ) : (
    <NotFoundPage />
  );
}

function PostPeople({ postId, list }: { postId: string; list: ListName }) {
  const me = useCurrentUser();
  const query = usePost(postId);
  const post = flattenPages(query.data)[0];
  const { title, intro } = LISTS[list];
  usePageTitle(post ? `${title} of a post by ${post.author.name}` : title);

  if (query.isPending) return <UserListSkeleton />;
  if (query.isError && !(isApiClientError(query.error) && query.error.status === 404)) {
    return <ErrorState message="Could not load this post." onRetry={() => void query.refetch()} />;
  }
  if (!post) return <PostGone />;

  return (
    <div className="space-y-4">
      <div className="bg-card rounded-xl border p-4">
        <h1 className="text-xl font-bold">{title}</h1>
        <p className="text-muted-foreground text-sm">
          {intro}{' '}
          <Link to={`/p/${post.id}`} className="text-foreground underline underline-offset-4">
            {post.author.id === me.id ? 'your post' : `the post by ${post.author.name}`}
          </Link>
          .
        </p>
      </div>
      <NavTabs
        label="Lists of this post"
        tabs={[
          { to: `/p/${post.id}/likes`, label: 'Likes' },
          { to: `/p/${post.id}/reposts`, label: 'Reposts' },
          { to: `/p/${post.id}/quotes`, label: 'Quotes' },
        ]}
      />
      {list === 'likes' ? (
        <Likes postId={post.id} />
      ) : list === 'reposts' ? (
        <Reposts post={post} />
      ) : (
        <Quotes postId={post.id} />
      )}
    </div>
  );
}

function Likes({ postId }: { postId: string }) {
  return (
    <UserList
      query={usePostLikes(postId)}
      label="People who liked this post"
      errorMessage="Could not load who liked this post."
      empty={{ title: 'No likes yet', description: 'Nobody has liked this post so far.' }}
    />
  );
}

function Reposts({ post }: { post: Post }) {
  return (
    <UserList
      query={usePostReposts(post.id)}
      label="People who reposted this post"
      errorMessage="Could not load who reposted this post."
      // The post's count is reposts and quotes together: say where the rest of it is.
      empty={
        post.repostCount > 0
          ? {
              title: 'Nobody reposted it as it is',
              description: 'Everyone who shared this post added words of their own: see Quotes.',
            }
          : { title: 'No reposts yet', description: 'Nobody has reposted this post so far.' }
      }
    />
  );
}

function Quotes({ postId }: { postId: string }) {
  return (
    <PostList
      query={usePostQuotes(postId)}
      label="Posts that quote this post"
      errorMessage="Could not load the quotes."
      empty={{ title: 'No quotes yet', description: 'Nobody has quoted this post so far.' }}
    />
  );
}
