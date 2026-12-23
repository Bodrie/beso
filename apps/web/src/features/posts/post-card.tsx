import { type CommentSort, POST_MAX_LENGTH, type Post } from '@beso/shared';
import { cn } from 'cn';
import {
  BookmarkIcon,
  HeartIcon,
  LockIcon,
  MessageCircleIcon,
  PinIcon,
  Repeat2Icon,
} from 'lucide-react';
import { type ReactNode, Suspense, lazy, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { EditedMarker } from '@/components/edited-marker';
import { InlineEditor } from '@/components/inline-editor';
import { Lightbox } from '@/components/lightbox';
import { RichText } from '@/components/rich-text';
import { UserAvatar } from '@/components/user-avatar';
import { UserLink } from '@/components/user-link';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/features/auth/current-user';
import { CommentsSection } from '@/features/comments/comments-section';
import { focusLater } from '@/lib/focus';
import { useDoubleTap } from '@/lib/use-double-tap';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { LikedBy } from './liked-by';
import { PostImages } from './post-images';
import { PostMenu } from './post-menu';
import { PostPoll } from './post-poll';
import { QuotedPostCard } from './quoted-post-card';
import { RepostControl } from './repost-control';
import { SendPostButton } from './send-post-button';
import { useToggleBookmark, useToggleLike, useUpdatePost } from './use-post-mutations';
import { isApiClientError } from '@/lib/api/client';
import { fetchPostRevisions } from '@/lib/api/posts';
import { queryKeys } from '@/lib/query-keys';

// A shared badge (ADR 0021, "Rewards") needs the catalogue, which the first paint must not carry.
const PostBadge = lazy(async () => ({
  default: (await import('@/features/achievements/badge-card')).PostBadge,
}));

// The card of the text's first link (ADR 0024): a chunk of its own, like the badge.
const LinkCard = lazy(async () => ({ default: (await import('./link-card')).LinkCard }));

type PostCardProps = {
  post: Post;
  /** The post's own page: comments open and not collapsible, the picture taller. */
  expanded?: boolean;
  /** Controlled comment sort (the post page keeps it in the URL). */
  commentSort?: CommentSort;
  onCommentSortChange?: (sort: CommentSort) => void;
  /** A comment to scroll to and ring (`?comment=` on the post page). */
  highlightCommentId?: string | null;
  /** First on its author's profile, marked so. */
  pinned?: boolean;
  /** A line between the post and its buttons (the post page's counts of likes and reposts). */
  summary?: ReactNode;
};

export function PostCard({
  post,
  expanded = false,
  commentSort,
  onCommentSortChange,
  highlightCommentId,
  pinned = false,
  summary,
}: PostCardProps) {
  const me = useCurrentUser();
  const toggleLike = useToggleLike();
  const toggleBookmark = useToggleBookmark();
  const [commentsOpen, setCommentsOpen] = useState(expanded);
  const [editing, setEditing] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  // The editor replaces the text and takes focus; when it goes, focus returns to the menu.
  const stopEditing = () => {
    setEditing(false);
    focusLater(menuRef);
  };
  const update = useUpdatePost();
  // A finger's double tap on the post likes it (never unlikes), with a heart where it landed.
  const [burst, setBurst] = useState<{ x: number; y: number; key: number } | null>(null);
  const doubleTap = useDoubleTap((point) => {
    if (!post.likedByMe) toggleLike.mutate({ postId: post.id, liked: false });
    setBurst({ ...point, key: Date.now() });
  });
  const profile = `/u/${post.author.username}`;
  const headingId = `post-${post.id}-author`;

  return (
    <article
      aria-labelledby={headingId}
      className="bg-card text-card-foreground rounded-xl border shadow-sm"
    >
      {pinned ? (
        <p className="text-muted-foreground flex items-center gap-1.5 px-5 pt-3 text-xs">
          <PinIcon className="size-3.5" aria-hidden="true" />
          <span>Pinned</span>
        </p>
      ) : post.repost ? (
        <p className="text-muted-foreground flex items-center gap-1.5 px-5 pt-3 text-xs">
          <Repeat2Icon className="size-3.5" aria-hidden="true" />
          <span>
            {post.repost.by.id === me.id ? 'You' : <UserLink user={post.repost.by} />} reposted
          </span>
        </p>
      ) : null}
      <header
        className={cn('flex items-start gap-3 px-5', pinned || post.repost ? 'pt-2' : 'pt-5')}
      >
        <Link to={profile} aria-hidden="true" tabIndex={-1}>
          <UserAvatar user={post.author} />
        </Link>
        <div className="min-w-0 flex-1">
          <Link
            id={headingId}
            to={profile}
            className="block truncate font-semibold hover:underline"
          >
            {post.author.name}
          </Link>
          <p className="text-muted-foreground truncate text-xs">
            @{post.author.username} ·{' '}
            <Link to={`/p/${post.id}`} className="hover:underline">
              <time dateTime={post.createdAt} title={formatDateTime(post.createdAt)}>
                {formatRelativeTime(post.createdAt)}
              </time>
              <span className="sr-only">, {formatDateTime(post.createdAt)}, open post</span>
            </Link>
            {post.followersOnly ? (
              // A private account's post (ADR 0025): read by its followers, carried on by nobody.
              <>
                {' '}
                <LockIcon className="inline size-3 align-[-1px]" aria-hidden="true" />
                <span className="sr-only">Only followers can see this</span>
              </>
            ) : null}
            {post.editedAt ? (
              <>
                {' · '}
                <EditedMarker
                  editedAt={post.editedAt}
                  queryKey={queryKeys.revisions.post(post.id)}
                  fetchRevisions={(options) => fetchPostRevisions(post.id, options)}
                />
              </>
            ) : null}
          </p>
        </div>
        <PostMenu
          post={post}
          isAuthor={post.author.id === me.id}
          onEdit={() => setEditing(true)}
          triggerRef={menuRef}
        />
      </header>

      <div className="relative touch-manipulation px-5 pt-3" {...doubleTap.handlers}>
        {burst ? (
          <HeartIcon
            key={burst.key}
            aria-hidden="true"
            className="like-burst text-like pointer-events-none absolute z-10 size-20 fill-current drop-shadow-md"
            style={{ left: burst.x, top: burst.y }}
            onAnimationEnd={() => setBurst(null)}
          />
        ) : null}
        {editing ? (
          <InlineEditor
            initial={post.content}
            maxLength={POST_MAX_LENGTH}
            label="Edit post"
            pending={update.isPending}
            onSave={(content) =>
              update.mutate(
                { postId: post.id, input: { content } },
                {
                  onSuccess: stopEditing,
                  onError: (error) =>
                    toast.error(
                      isApiClientError(error) ? error.message : 'Could not save the post',
                    ),
                },
              )
            }
            onCancel={stopEditing}
          />
        ) : (
          <RichText
            text={post.content}
            mentions={post.mentions}
            hashtags
            className="text-[15px]/6 break-words whitespace-pre-wrap"
          />
        )}
        {post.poll ? <PostPoll postId={post.id} poll={post.poll} className="mt-3" /> : null}
        {post.achievement ? (
          // A fixed height while the badge chunk loads, so the card does not jump.
          <Suspense fallback={<div className="mt-3 h-20 rounded-lg border" />}>
            <PostBadge
              achievementKey={post.achievement}
              username={post.author.username}
              className="mt-3"
            />
          </Suspense>
        ) : null}
        {post.link ? (
          // The frame of the card while its chunk loads: the picture's space, then the text's.
          <Suspense
            fallback={
              <div className="mt-3 rounded-lg border">
                {post.link.image ? <div className="aspect-[1.91/1]" /> : null}
                <div className="h-20" />
              </div>
            }
          >
            <LinkCard link={post.link} className="mt-3" />
          </Suspense>
        ) : null}
        {post.quotedPost ? <QuotedPostCard embed={post.quotedPost} className="mt-3" /> : null}
        <PostImages
          images={post.images}
          alt={`Posted by ${post.author.name}`}
          onOpen={(index) => doubleTap.single(() => setViewing(index))}
          maxHeightRem={expanded ? 40 : 32}
          className="mt-3"
        />
        <Lightbox
          images={post.images}
          index={viewing}
          onIndexChange={setViewing}
          title={`Pictures posted by ${post.author.name}`}
          alt={`Posted by ${post.author.name}`}
        />
      </div>
      {summary}

      <footer className="flex items-center gap-1 px-3 pt-2 pb-2">
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={post.likedByMe}
          className={cn('gap-1.5', post.likedByMe && 'text-like hover:text-like')}
          onClick={() => toggleLike.mutate({ postId: post.id, liked: post.likedByMe })}
        >
          <HeartIcon className={cn(post.likedByMe && 'fill-current')} />
          {/* The name stays "Like"; `aria-pressed` says whether it is (review A13). */}
          <span className="sr-only">Like</span>{' '}
          <span className="tabular-nums">{post.likeCount}</span>
        </Button>
        <RepostControl post={post} />
        {expanded ? (
          <span className="text-primary inline-flex h-8 items-center gap-1.5 px-3 text-sm font-medium">
            <MessageCircleIcon className="size-4" aria-hidden="true" />
            <span className="sr-only">Comments</span>{' '}
            <span className="tabular-nums">{post.commentCount}</span>
          </span>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={commentsOpen}
            className={cn('gap-1.5', commentsOpen && 'text-primary')}
            onClick={() => setCommentsOpen((open) => !open)}
          >
            <MessageCircleIcon />
            <span className="sr-only">Comments</span>{' '}
            <span className="tabular-nums">{post.commentCount}</span>
          </Button>
        )}
        <SendPostButton post={post} />
        <Button
          variant="ghost"
          size="sm"
          aria-label="Bookmark"
          aria-pressed={post.bookmarkedByMe}
          className={cn('ml-auto', post.bookmarkedByMe && 'text-primary hover:text-primary')}
          onClick={() =>
            toggleBookmark.mutate({ postId: post.id, bookmarked: post.bookmarkedByMe })
          }
        >
          <BookmarkIcon className={cn(post.bookmarkedByMe && 'fill-current')} />
        </Button>
      </footer>
      <LikedBy post={post} />

      {commentsOpen ? (
        <CommentsSection
          post={post}
          sort={commentSort}
          onSortChange={onCommentSortChange}
          highlightId={highlightCommentId}
        />
      ) : null}
    </article>
  );
}
