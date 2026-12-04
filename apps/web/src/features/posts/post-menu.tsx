import type { Post } from '@beso/shared';
import {
  FlagIcon,
  HeartIcon,
  LinkIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  Trash2Icon,
} from 'lucide-react';
import { type RefObject, Suspense, lazy, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCurrentUser } from '@/features/auth/current-user';
import { useDeletePost, usePinPost } from './use-post-mutations';

// Reporting is rare: the dialog loads when it is first opened, not with the feed's first paint.
const ReportDialog = lazy(() =>
  import('@/features/moderation/report-dialog').then((module) => ({
    default: module.ReportDialog,
  })),
);

const postUrl = (postId: string): string => `${window.location.origin}/p/${postId}`;

type PostMenuProps = {
  post: Post;
  isAuthor: boolean;
  onEdit: () => void;
  /** The options button, so focus can come back to it after the editor or the dialog. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
};

/**
 * Copy link and the way to who liked and reposted it for everyone; pin, edit and delete for the
 * author, report for everyone else.
 */
export function PostMenu({ post, isAuthor, onEdit, triggerRef }: PostMenuProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const remove = useDeletePost();
  const pin = usePinPost();
  const pinned = useCurrentUser().pinnedPostId === post.id;
  const navigate = useNavigate();
  // After choosing a page focus belongs to that page, not back on this button.
  const navigated = useRef(false);
  const openLists = () => {
    navigated.current = true;
    void navigate(`/p/${post.id}/${post.likeCount > 0 ? 'likes' : 'reposts'}`);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(postUrl(post.id));
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy the link');
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={triggerRef} variant="ghost" size="icon-sm" aria-label="Post options">
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (navigated.current) event.preventDefault();
            navigated.current = false;
          }}
        >
          <DropdownMenuItem onSelect={() => void copyLink()}>
            <LinkIcon /> Copy link
          </DropdownMenuItem>
          {post.likeCount + post.repostCount > 0 ? (
            <DropdownMenuItem onSelect={openLists}>
              <HeartIcon /> Likes and reposts
            </DropdownMenuItem>
          ) : null}
          {isAuthor ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => pin.mutate({ postId: post.id, pinned })}>
                {pinned ? (
                  <>
                    <PinOffIcon /> Unpin from your profile
                  </>
                ) : (
                  <>
                    <PinIcon /> Pin to your profile
                  </>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onEdit}>
                <PencilIcon /> Edit post
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmOpen(true)}>
                <Trash2Icon /> Delete post
              </DropdownMenuItem>
            </>
          ) : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setReporting(true)}>
                <FlagIcon /> Report post
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {reporting ? (
        <Suspense fallback={null}>
          <ReportDialog
            target={{ type: 'post', id: post.id }}
            open={reporting}
            onOpenChange={setReporting}
            returnFocusTo={() => triggerRef?.current?.focus()}
          />
        </Suspense>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        {/* Opened from a menu item, so Radix has no trigger to return focus to. */}
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef?.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this post?</AlertDialogTitle>
            <AlertDialogDescription>
              The post, its image and all of its comments will be removed. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => remove.mutate(post.id)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
