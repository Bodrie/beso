import { MESSAGE_MAX_LENGTH } from '@beso/shared';
import type { StoryGroup } from '@beso/shared/stories';
import { cn } from 'cn';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  EyeIcon,
  FlagIcon,
  PauseIcon,
  PlayIcon,
  SendIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { UserAvatar } from '@/components/user-avatar';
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
import { buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCurrentUser } from '@/features/auth/current-user';
import { useChat } from '@/features/chat/chat-context';
import { useEnsureDirect } from '@/features/chat/use-conversations';
import { ReportDialog } from '@/features/moderation/report-dialog';
import { UserList } from '@/features/users/user-list';
import { isApiClientError } from '@/lib/api/client';
import { formatRelativeTime } from '@/lib/format';
import { firstName } from '@/lib/names';
import { StorySurface } from './story-surface';
import { useDeleteStory, useStoryViewers, useViewStory } from './use-stories';

/** A press this long is a hold (it pauses), not a tap (which turns the page). */
const HOLD_MS = 300;
/** A finger dragged this far down closes the viewer. */
const SWIPE_CLOSE_PX = 80;
/** An answer in one press: sent as a message of that emoji. */
const REACTIONS = ['❤️', '😂', '😮', '😢', '👏', '🔥'] as const;

/** A control on the dark stage: the button's own colours are the page's, not the stage's. */
const control =
  'text-story-foreground hover:bg-story-foreground/15 focus-visible:outline-story-foreground inline-flex size-9 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 disabled:opacity-50 [&_svg]:size-5';

type StoryViewerProps = {
  /** The members whose stories can be paged through, in the row's order. */
  groups: StoryGroup[];
  /** Whose stories to start with. */
  startAt: string;
  onClose: () => void;
};

/** Where to enter a member's stories: the first one not opened yet, or the first. */
const entry = (group: StoryGroup): string =>
  (group.stories.find((story) => !story.seen) ?? group.stories[0])?.id ?? '';

/**
 * Stories one at a time, full screen (ADR 0026). A tap on the right or the right arrow goes on,
 * the left goes back; holding, Space or the button pauses; Escape, the cross or a swipe down
 * closes. The bar of the story on show fills in six seconds (`.story-progress` in the
 * stylesheet, which is where the pace is set) and then turns the page itself,
 * unless the member asked for reduced motion, in which case nothing moves on its own. An answer
 * is a chat message to the author that cites the story; the author sees who opened theirs.
 */
export function StoryViewer({ groups, startAt, onClose }: StoryViewerProps) {
  const me = useCurrentUser();
  const chat = useChat();
  const ensureDirect = useEnsureDirect();
  const { mutate: markViewed } = useViewStory();
  const remove = useDeleteStory();
  // The order as it was when the viewer opened: opening a story reorders the row behind it,
  // and the pages must not move under the reader.
  const [order] = useState(() => groups.map((group) => group.user.id));
  const [at, setAt] = useState(() => {
    const first = groups.find((group) => group.user.id === startAt);
    return first ? { userId: first.user.id, storyId: entry(first) } : null;
  });
  const [userPaused, setUserPaused] = useState(false);
  const [holding, setHolding] = useState(false);
  const [typing, setTyping] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [overlay, setOverlay] = useState<'viewers' | 'delete' | 'report' | null>(null);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const swipeFrom = useRef<number | null>(null);

  const group = at ? groups.find((item) => item.user.id === at.userId) : undefined;
  // A story taken down while it shows leaves its place to the first of what remains.
  const index = group
    ? Math.max(
        0,
        group.stories.findIndex((item) => item.id === at?.storyId),
      )
    : 0;
  const story = group?.stories[index];
  const own = group?.user.id === me.id;
  const viewers = useStoryViewers(story?.id ?? '', overlay === 'viewers' && story !== undefined);

  // Nothing left to show (the last story ended or was taken down): the viewer goes.
  const gone = story === undefined;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);

  const unseen = story !== undefined && !story.seen && !own ? story.id : null;
  useEffect(() => {
    if (unseen) markViewed(unseen);
  }, [unseen, markViewed]);

  useEffect(() => () => clearTimeout(holdTimer.current), []);

  if (!group || !story) return null;

  const member = (userId: string) => groups.find((item) => item.user.id === userId);
  const next = () => {
    const following = group.stories[index + 1];
    if (following) return setAt({ userId: group.user.id, storyId: following.id });
    const later = order
      .slice(order.indexOf(group.user.id) + 1)
      .map(member)
      .find((item) => item !== undefined);
    if (later) setAt({ userId: later.user.id, storyId: entry(later) });
    else onClose();
  };
  const previous = () => {
    const before = group.stories[index - 1];
    if (before) return setAt({ userId: group.user.id, storyId: before.id });
    const earlier = order
      .slice(0, Math.max(0, order.indexOf(group.user.id)))
      .toReversed()
      .map(member)
      .find((item) => item !== undefined);
    const last = earlier?.stories.at(-1);
    if (earlier && last) setAt({ userId: earlier.user.id, storyId: last.id });
  };

  const paused = userPaused || holding || typing || menuOpen || overlay !== null;
  const name = group.user.name;
  const first = firstName(name);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (overlay !== null || menuOpen) return;
    const { target } = event;
    if (target instanceof HTMLInputElement) return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      next();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      previous();
    } else if (
      event.key === ' ' &&
      !(target instanceof HTMLButtonElement) &&
      !(target instanceof HTMLAnchorElement)
    ) {
      event.preventDefault();
      setUserPaused((value) => !value);
    }
  };

  // A press that lasts is a hold: the story waits while it lasts and the release turns no page.
  const press = (event: PointerEvent<HTMLDivElement>) => {
    held.current = false;
    clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(() => {
      held.current = true;
      setHolding(true);
    }, HOLD_MS);
    swipeFrom.current = event.pointerType === 'mouse' ? null : event.clientY;
  };
  const release = (event: PointerEvent<HTMLDivElement>) => {
    clearTimeout(holdTimer.current);
    setHolding(false);
    const from = swipeFrom.current;
    swipeFrom.current = null;
    if (from !== null && event.clientY - from > SWIPE_CLOSE_PX) onClose();
  };
  const tap = (turn: () => void) => () => {
    if (held.current) {
      held.current = false;
      return;
    }
    turn();
  };

  const answer = async (content: string) => {
    setSending(true);
    try {
      const conversation = await ensureDirect.mutateAsync(group.user.id);
      await chat.sendMessage(conversation.id, { content, storyId: story.id });
      setReply('');
      toast.success(`Sent to ${first}`);
    } catch (error) {
      toast.error(isApiClientError(error) ? error.message : 'Could not send your answer');
    } finally {
      setSending(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const content = reply.trim();
    if (content.length > 0 && !sending) void answer(content);
  };

  const seenBy = story.views ?? 0;
  return (
    <>
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent
          ref={contentRef}
          showCloseButton={false}
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          // The dialog itself takes the focus: Space then pauses, the arrows turn the pages.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            contentRef.current?.focus();
          }}
          className="bg-story-stage text-story-foreground flex h-svh max-h-svh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:max-w-none"
        >
          <DialogTitle className="sr-only">Stories</DialogTitle>
          <output className="sr-only">
            Story {index + 1} of {group.stories.length} by {name}
            {story.image ? ', a picture' : ''}
            {story.text ? `: ${story.text}` : ''}
          </output>
          <div className="mx-auto flex h-full w-full max-w-md flex-col">
            <header className="space-y-2 px-3 pt-3 pb-2">
              <div className="flex gap-1" aria-hidden="true">
                {group.stories.map((item, position) => (
                  <span
                    key={item.id}
                    className="bg-story-foreground/30 h-0.5 flex-1 overflow-hidden rounded-full"
                  >
                    {position < index ? (
                      <span className="bg-story-foreground block size-full" />
                    ) : position === index ? (
                      <span
                        key={item.id}
                        data-paused={paused}
                        className="story-progress bg-story-foreground block size-full"
                        onAnimationEnd={next}
                      />
                    ) : null}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Link
                  to={`/u/${group.user.username}`}
                  onClick={onClose}
                  className="focus-visible:outline-story-foreground flex min-w-0 flex-1 items-center gap-2 rounded-md focus-visible:outline-2"
                >
                  <UserAvatar user={group.user} size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">
                      {own ? 'Your story' : name}
                    </span>
                    <time dateTime={story.createdAt} className="block text-xs opacity-80">
                      {formatRelativeTime(story.createdAt)}
                    </time>
                  </span>
                </Link>
                <button
                  type="button"
                  className={control}
                  aria-label={userPaused ? 'Play' : 'Pause'}
                  onClick={() => setUserPaused((value) => !value)}
                >
                  {userPaused ? <PlayIcon /> : <PauseIcon />}
                </button>
                <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className={control} aria-label="Story options">
                      <EllipsisIcon />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {own ? (
                      <DropdownMenuItem variant="destructive" onSelect={() => setOverlay('delete')}>
                        <Trash2Icon /> Take down
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onSelect={() => setOverlay('report')}>
                        <FlagIcon /> Report story
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                <button type="button" className={control} aria-label="Close" onClick={onClose}>
                  <XIcon />
                </button>
              </div>
            </header>

            <div
              className="relative min-h-0 flex-1 touch-none select-none"
              onPointerDown={press}
              onPointerUp={release}
              onPointerCancel={release}
              onPointerLeave={release}
            >
              <StorySurface story={story} contain className="size-full sm:rounded-xl" />
              <button
                type="button"
                aria-label="Previous story"
                onClick={tap(previous)}
                className="focus-visible:outline-story-foreground absolute inset-y-0 left-0 flex w-1/3 items-center justify-start rounded-l-xl ps-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
              >
                <ChevronLeftIcon
                  className="pointer-fine:opacity-80 size-6 opacity-0"
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                aria-label="Next story"
                onClick={tap(next)}
                className="focus-visible:outline-story-foreground absolute inset-y-0 right-0 flex w-2/3 items-center justify-end rounded-r-xl pe-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
              >
                <ChevronRightIcon
                  className="pointer-fine:opacity-80 size-6 opacity-0"
                  aria-hidden="true"
                />
              </button>
            </div>

            <footer className="px-3 pt-2 pb-3">
              {own ? (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => setOverlay('viewers')}
                  className="hover:bg-story-foreground/15 focus-visible:outline-story-foreground inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium focus-visible:outline-2"
                >
                  <EyeIcon className="size-4" aria-hidden="true" />
                  {seenBy === 0
                    ? 'Nobody has seen it yet'
                    : `Seen by ${seenBy} ${seenBy === 1 ? 'member' : 'members'}`}
                </button>
              ) : group.canReply ? (
                <form className="space-y-2" onSubmit={submit}>
                  <div className="flex justify-between gap-1">
                    {REACTIONS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        className={cn(control, 'text-xl')}
                        aria-label={`Answer with ${emoji}`}
                        disabled={sending}
                        onClick={() => void answer(emoji)}
                      >
                        <span aria-hidden="true">{emoji}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={reply}
                      maxLength={MESSAGE_MAX_LENGTH}
                      aria-label={`Answer ${first}`}
                      placeholder={`Answer ${first}…`}
                      onChange={(event) => setReply(event.target.value)}
                      onFocus={() => setTyping(true)}
                      onBlur={() => setTyping(false)}
                      className="border-story-foreground/40 placeholder:text-story-foreground/70 focus-visible:outline-story-foreground h-9 min-w-0 flex-1 rounded-full border bg-transparent px-4 text-base focus-visible:outline-2 md:pointer-fine:text-sm"
                    />
                    <button
                      type="submit"
                      className={control}
                      aria-label="Send answer"
                      disabled={sending || reply.trim().length === 0}
                    >
                      <SendIcon />
                    </button>
                  </div>
                </form>
              ) : (
                <p className="py-1.5 text-center text-sm opacity-80">
                  {first} is not taking messages, so there is no answering this one.
                </p>
              )}
            </footer>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={overlay === 'viewers'}
        onOpenChange={(open) => setOverlay(open ? 'viewers' : null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Seen by</DialogTitle>
            <DialogDescription>Who opened this story, the latest first.</DialogDescription>
          </DialogHeader>
          <UserList
            query={viewers}
            label="Seen by"
            errorMessage="Could not load who saw it."
            empty={{
              title: 'Nobody yet',
              description: 'Whoever opens this story shows up here.',
            }}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={overlay === 'delete'}
        onOpenChange={(open) => setOverlay(open ? 'delete' : null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Take this story down?</AlertDialogTitle>
            <AlertDialogDescription>
              It disappears for everyone now instead of when its day is over. Answers people sent
              you stay in your chats.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => remove.mutate(story.id)}
            >
              Take down
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ReportDialog
        target={{ type: 'story', id: story.id }}
        open={overlay === 'report'}
        onOpenChange={(open) => setOverlay(open ? 'report' : null)}
      />
    </>
  );
}
