import { useQueryClient } from '@tanstack/react-query';
import {
  type Conversation,
  MESSAGE_MAX_LENGTH,
  type ReactionType,
  type ReplyRef,
  type StoredImage,
  emojiCount,
  isEmojiOnly,
} from '@beso/shared';
import { cn } from 'cn';
import dayjs from 'dayjs';
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  BellOffIcon,
  BellRingIcon,
  DownloadIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  ReplyIcon,
  SearchIcon,
  Trash2Icon,
  UsersIcon,
} from 'lucide-react';
import { type UIEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { EditedMarker } from '@/components/edited-marker';
import { ErrorState } from '@/components/empty-state';
import { InlineEditor } from '@/components/inline-editor';
import { Lightbox } from '@/components/lightbox';
import { LongPressArea } from '@/components/long-press-area';
import { RichText } from '@/components/rich-text';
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
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { useCurrentUser } from '@/features/auth/current-user';
import { type PressAction, ReactionBar, ReactionPicker } from '@/features/comments/reaction-bar';
import { isApiClientError } from '@/lib/api/client';
import { fetchMessageRevisions } from '@/lib/api/conversations';
import { savePictures } from '@/lib/download';
import { formatDateTime, formatDayLabel, formatTime } from '@/lib/format';
import { fetchMessagesThrough } from '@/lib/api/chat-extras';
import { type Pages, flattenPages } from '@/lib/infinite';
import { firstName } from '@/lib/names';
import { queryKeys } from '@/lib/query-keys';
import { useChat } from './chat-context';
import { SharedPostCard } from './shared-post-card';
import { StoryQuote } from './story-quote';
import { ConversationAvatar } from './conversation-avatar';
import {
  OWN_NOTES_HINT,
  attachmentPhrase,
  conversationName,
  directPeer,
  isAdmin,
  isOwnNotes,
  memberById,
  quoteOf,
  reactionSummaryOf,
  replyQuoteText,
  seenText,
  systemLineText,
  typingText,
} from './conversation-display';
import { GroupMembersDialog } from './group-members-dialog';
import { PinnedBar } from './pinned-bar';
import ThreadSearchDialog from './thread-search-dialog';
import { usePin, useSetMuted } from './use-chat-extras';
import { GroupTitleEditor } from './group-title-editor';
import {
  type ThreadMessage,
  appendToThread,
  markFailedInThread,
  removeFromThread,
  replaceInThread,
  replaceMessage,
  upsertConversation,
} from './message-cache';
import { MessageComposer, type OutgoingMessage } from './message-composer';
import { MessagePictures } from './message-pictures';
import { PresenceDot } from './presence-dot';
import { TypingIndicator } from './typing-indicator';
import { useDeleteMessage, useMessages } from './use-conversations';
import { useEditMessage, useReactToMessage } from './use-message-actions';
import { VoiceNote } from './voice/voice-note';
import { voicePlayer } from './voice/voice-player';

const GROUP_GAP_MS = 5 * 60 * 1000;
const NEAR_BOTTOM_PX = 80;
const LOAD_OLDER_PX = 200;

type ThreadProps = {
  conversation: Conversation;
  /** Inside a chat window, which brings its own header. */
  embedded?: boolean;
  className?: string;
};

export function Thread({ conversation, embedded = false, className }: ThreadProps) {
  const me = useCurrentUser();
  const chat = useChat();
  const queryClient = useQueryClient();
  const thread = useMessages(conversation.id);
  const setMuted = useSetMuted();
  const messages = useMemo(() => flattenPages(thread.data).toReversed(), [thread.data]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  // While an older page loads: a message on screen and how far below the top of the view it
  // sits, so the view can be put back once the page is in above it.
  const anchor = useRef<{ element: Element; offset: number } | null>(null);
  // Messages from others that arrived while the viewer was scrolled up, offered as a pill.
  const [newBelow, setNewBelow] = useState(0);
  const [renaming, setRenaming] = useState(false);
  // The message the composer answers ("Reply" on a bubble), until it is sent or cancelled.
  const [replyTo, setReplyTo] = useState<ThreadMessage | null>(null);
  // A message the thread is being taken to while the page that holds it is on its way.
  const seeking = useRef<string | null>(null);
  const [searching, setSearching] = useState(false);
  const pin = usePin(conversation.id);
  const { activateConversation, markRead, setTyping } = chat;

  const peer = directPeer(conversation, me.id);
  // The viewer's notes to themselves: their own name and picture, and nobody to wait for.
  const own = isOwnNotes(conversation, me.id);
  const name = conversationName(conversation, me.id);
  const admin = conversation.kind === 'group' && isAdmin(conversation, me.id);
  // The pin (R24) is either side's in a direct chat and the admins' in a group.
  const canPin = conversation.kind === 'direct' || admin;
  const online = peer && !own ? chat.isOnline(peer.id) : false;
  const typingNames = chat
    .typingIn(conversation.id)
    .map((userId) => memberById(conversation, userId)?.user.name ?? 'Someone');
  const typing = typingText(typingNames);

  useEffect(() => activateConversation(conversation.id), [activateConversation, conversation.id]);
  // A voice message playing in this thread stops when the thread leaves the screen.
  useEffect(() => () => voicePlayer.stopConversation(conversation.id), [conversation.id]);

  // Whatever is still unread gets marked once the thread is on screen.
  const hasUnread = conversation.unreadCount > 0;
  useEffect(() => {
    if (!hasUnread) return undefined;
    const readIfVisible = () => {
      if (document.visibilityState === 'visible') void markRead(conversation.id);
    };
    readIfVisible();
    document.addEventListener('visibilitychange', readIfVisible);
    return () => document.removeEventListener('visibilitychange', readIfVisible);
  }, [hasUnread, markRead, conversation.id]);

  // One announcement per message from somebody else, and none for the history that was
  // already there (or is loaded on scroll-up).
  const [announcement, setAnnouncement] = useState('');
  const newestSeenAt = useRef<string | null>(null);
  useEffect(() => {
    if (thread.isPending) return;
    const latest = messages.at(-1)?.createdAt ?? null;
    if (newestSeenAt.current === null) {
      newestSeenAt.current = latest ?? '';
      return;
    }
    const since = newestSeenAt.current;
    const arrived = messages.filter(
      (message) => message.senderId !== me.id && message.createdAt > since,
    );
    const fresh = arrived.at(-1);
    if (latest && latest > since) newestSeenAt.current = latest;
    if (!fresh) return;
    if (fresh.kind === 'system') {
      if (fresh.system) setAnnouncement(systemLineText(fresh.system, conversation, me.id));
    } else {
      const sender = firstName(memberById(conversation, fresh.senderId)?.user.name ?? 'Someone');
      setAnnouncement(`${sender}: ${fresh.content || `sent ${attachmentPhrase(fresh)}`}`);
    }
    // Scrolled up through the history: the new messages wait below, behind a pill.
    const unseen = arrived.filter((message) => message.kind === 'user').length;
    if (!stickToBottom.current && unseen > 0) setNewBelow((count) => count + unseen);
  }, [messages, me.id, conversation, thread.isPending]);

  // Stay pinned to the newest message (or the typing dots) unless the viewer scrolled up.
  const messageCount = messages.length;
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if ((messageCount > 0 || typing) && element && stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messageCount, typing]);

  // ...and through whatever changes a height after the render: a picture whose file arrives,
  // a reaction, the keyboard or a taller composer shrinking the view.
  useEffect(() => {
    const element = scrollRef.current;
    const content = contentRef.current;
    if (!element || !content) return undefined;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  /** Remembers the first message on screen and its distance from the top of the view. */
  const rememberAnchor = () => {
    const element = scrollRef.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const first = Array.from(element.querySelectorAll('ol > li')).find(
      (item) => item.getBoundingClientRect().bottom > top,
    );
    anchor.current = first
      ? { element: first, offset: first.getBoundingClientRect().top - top }
      : null;
  };

  // The older page is in (it lands in the render that ends the fetch) or the attempt is over:
  // the remembered message goes back to where it was on screen. A browser that keeps it there
  // by itself (scroll anchoring) leaves nothing to correct; adding the page's height on top of
  // that used to throw the view a page down.
  const fetchingOlder = thread.isFetchingNextPage;
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const kept = anchor.current;
    if (fetchingOlder || !element || !kept) return;
    anchor.current = null;
    if (stickToBottom.current || !kept.element.isConnected) return;
    const top = element.getBoundingClientRect().top;
    element.scrollTop += kept.element.getBoundingClientRect().top - top - kept.offset;
  }, [fetchingOlder]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    stickToBottom.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    if (stickToBottom.current) setNewBelow((count) => (count === 0 ? count : 0));
    if (thread.isFetchingNextPage) {
      // Scrolling on while the page loads: keep what is on screen now, not what was.
      if (anchor.current) rememberAnchor();
    } else if (element.scrollTop < LOAD_OLDER_PX && thread.hasNextPage) {
      rememberAnchor();
      void thread.fetchNextPage();
    }
  };

  const jumpToNewest = () => {
    const element = scrollRef.current;
    stickToBottom.current = true;
    setNewBelow(0);
    if (element) element.scrollTop = element.scrollHeight;
  };

  /** Scrolls to a loaded message and rings it; false when the thread has not loaded it. */
  const showMessage = (id: string): boolean => {
    if (!revealMessage(scrollRef.current, id)) return false;
    // Going there on purpose: the view is no longer held at the newest message.
    stickToBottom.current = false;
    return true;
  };

  /**
   * Goes to a message: a quote's original, the pin, a search result. One the thread has not
   * loaded comes with everything between it and the loaded part in one request (R24), added
   * as a page of the history, so the thread stays in one piece however far back it is.
   */
  const goToMessage = async (id: string) => {
    if (showMessage(id)) return;
    const key = queryKeys.conversations.messages(conversation.id);
    const cursor = queryClient.getQueryData<Pages<ThreadMessage>>(key)?.pages.at(-1)?.nextCursor;
    if (!cursor) {
      toast('That message is no longer in this chat');
      return;
    }
    try {
      const page = await fetchMessagesThrough(conversation.id, id, cursor);
      queryClient.setQueryData<Pages<ThreadMessage>>(
        key,
        (data) =>
          data && { pages: [...data.pages, page], pageParams: [...data.pageParams, cursor] },
      );
      seeking.current = id;
    } catch (error) {
      toast.error(isApiClientError(error) ? error.message : 'Could not open that message');
    }
  };
  // The page with the wanted message is in the list: go there.
  useEffect(() => {
    const wanted = seeking.current;
    if (!wanted || !messages.some((message) => message.id === wanted)) return;
    if (revealMessage(scrollRef.current, wanted)) {
      seeking.current = null;
      stickToBottom.current = false;
    }
  }, [messages]);

  const send = async (outgoing: OutgoingMessage, retryOf?: string) => {
    if (retryOf) removeFromThread(queryClient, conversation.id, retryOf);
    const pictures = outgoing.images ?? [];
    const temp: ThreadMessage = {
      id: `pending-${crypto.randomUUID()}`,
      conversationId: conversation.id,
      senderId: me.id,
      kind: 'user',
      content: outgoing.content,
      // The local previews, at the uploads' sizes, until the server's copy takes their place.
      images: pictures.map((picture) => ({
        url: picture.previewUrl,
        width: picture.width,
        height: picture.height,
      })),
      imageKeys: pictures.map((picture) => picture.key),
      image: null,
      imageUrl: null,
      voice: outgoing.voice ?? null,
      voiceKey: outgoing.voiceKey,
      sharedPost: null,
      replyTo: outgoing.replyTo ?? null,
      story: null,
      editedAt: null,
      deletedAt: null,
      system: null,
      reactions: [],
      createdAt: new Date().toISOString(),
      status: 'sending',
    };
    stickToBottom.current = true;
    appendToThread(queryClient, conversation.id, temp);
    try {
      const message = await chat.sendMessage(conversation.id, {
        content: outgoing.content,
        imageKeys: pictures.length > 0 ? pictures.map((picture) => picture.key) : undefined,
        voiceKey: outgoing.voiceKey,
        voicePeaks: outgoing.voice?.peaks,
        replyToId: outgoing.replyTo?.id,
      });
      replaceInThread(queryClient, conversation.id, temp.id, message);
      upsertConversation(queryClient, message, { countUnread: false });
      // The bubble shows the server's copy now. A failed one keeps the previews for "Retry".
      for (const picture of pictures) URL.revokeObjectURL(picture.previewUrl);
      if (outgoing.voice) URL.revokeObjectURL(outgoing.voice.url);
    } catch (error) {
      markFailedInThread(queryClient, conversation.id, temp.id);
      toast.error(isApiClientError(error) ? error.message : 'Could not send the message');
    }
  };

  const subtitle = own
    ? OWN_NOTES_HINT
    : typing
      ? conversation.kind === 'direct'
        ? 'typing…'
        : typing
      : peer
        ? online
          ? 'Online'
          : `@${peer.username}`
        : `${conversation.members.length} members`;

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      {embedded ? null : (
        <header className="flex items-center gap-3 border-b px-3 py-2.5">
          <Button
            asChild
            variant="ghost"
            size="icon-sm"
            className="md:hidden"
            aria-label="Back to conversations"
          >
            <Link to="/messages">
              <ArrowLeftIcon />
            </Link>
          </Button>
          {peer ? (
            <Link
              to={`/u/${peer.username}`}
              className="relative shrink-0"
              aria-hidden="true"
              tabIndex={-1}
            >
              <ConversationAvatar conversation={conversation} meId={me.id} />
              <PresenceDot online={online} />
            </Link>
          ) : (
            <ConversationAvatar conversation={conversation} meId={me.id} />
          )}
          <div className="min-w-0 flex-1">
            {renaming ? (
              <GroupTitleEditor conversation={conversation} onDone={() => setRenaming(false)} />
            ) : (
              <>
                <h2 className="truncate font-semibold">
                  {peer ? (
                    <Link to={`/u/${peer.username}`} className="hover:underline">
                      {name}
                    </Link>
                  ) : (
                    name
                  )}
                </h2>
                <p
                  className={cn(
                    'truncate text-xs',
                    typing ? 'text-primary' : 'text-muted-foreground',
                  )}
                >
                  {subtitle}
                </p>
              </>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Search this chat"
            aria-haspopup="dialog"
            onClick={() => setSearching(true)}
          >
            <SearchIcon />
          </Button>
          {/* The viewer's own (R22): the name stays, `aria-pressed` says whether it is on.
              Their notes to themselves never ring, so there is nothing to silence. */}
          {own ? null : (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Mute chat"
              aria-pressed={conversation.muted}
              disabled={setMuted.isPending}
              onClick={() => setMuted.mutate({ id: conversation.id, muted: !conversation.muted })}
            >
              {conversation.muted ? <BellOffIcon /> : <BellRingIcon />}
            </Button>
          )}
          {admin && !renaming ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Rename group"
              onClick={() => setRenaming(true)}
            >
              <PencilIcon />
            </Button>
          ) : null}
          {conversation.kind === 'group' ? (
            <GroupMembersDialog conversation={conversation}>
              <Button variant="ghost" size="icon-sm" aria-label="Group members">
                <UsersIcon />
              </Button>
            </GroupMembersDialog>
          ) : null}
        </header>
      )}
      {!embedded && conversation.pinnedMessageId ? (
        <PinnedBar
          conversation={conversation}
          loaded={messages.find((message) => message.id === conversation.pinnedMessageId)}
          canUnpin={canPin}
          onOpen={(id) => void goToMessage(id)}
        />
      ) : null}
      {searching ? (
        <ThreadSearchDialog
          conversation={conversation}
          open={searching}
          onOpenChange={setSearching}
          onPick={(id) => void goToMessage(id)}
        />
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          // `overscroll-contain`: the end of the history does not hand the swipe on to the page
          // (which would move the whole layout, or pull to refresh on a phone).
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
          tabIndex={0}
          role="log"
          aria-label={
            own ? 'Your notes to yourself' : peer ? `Conversation with ${name}` : `Group ${name}`
          }
          // Off: with the default "polite" every page of history, every optimistic bubble and
          // every "Sending…"/"Seen" swap would be read out. New messages from others are
          // announced once, through the status line below the log.
          aria-live="off"
        >
          <div ref={contentRef}>
            {thread.isPending ? (
              <ThreadSkeleton />
            ) : thread.isError ? (
              <ErrorState
                message="Could not load this conversation."
                onRetry={() => void thread.refetch()}
              />
            ) : (
              <>
                {messages.length === 0 ? (
                  <p className="text-muted-foreground py-10 text-center text-sm">
                    {own
                      ? 'This is your own space: notes, links and pictures to keep. Only you see it.'
                      : peer
                        ? `This is the beginning of your conversation with ${name}.`
                        : `This is the beginning of ${name}. Say hi to everyone.`}
                  </p>
                ) : (
                  <MessageList
                    messages={messages}
                    meId={me.id}
                    conversation={conversation}
                    onJump={(id) => void goToMessage(id)}
                    pinnedId={conversation.pinnedMessageId}
                    onPin={canPin ? (messageId) => pin.mutate(messageId) : undefined}
                    onReply={setReplyTo}
                    onRetry={(message) =>
                      void send(
                        {
                          content: message.content,
                          images: message.images.flatMap((image, index) => {
                            const key = message.imageKeys?.[index];
                            return key ? [{ key, previewUrl: image.url, ...sizeOf(image) }] : [];
                          }),
                          voiceKey: message.voiceKey,
                          voice: message.voice ?? undefined,
                          replyTo:
                            message.replyTo && 'id' in message.replyTo
                              ? message.replyTo
                              : undefined,
                        },
                        message.id,
                      )
                    }
                  />
                )}
                {typing ? <TypingIndicator text={typing} className="mt-1" /> : null}
              </>
            )}
          </div>
        </div>
        {thread.isFetchingNextPage ? (
          // Over the history rather than in it, so nothing on screen moves while it loads.
          <div className="bg-card text-muted-foreground absolute top-2 left-1/2 flex -translate-x-1/2 rounded-full border p-1.5 shadow-sm">
            <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
            <span className="sr-only">Loading older messages</span>
          </div>
        ) : null}
        {newBelow > 0 ? (
          <Button
            type="button"
            size="sm"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-md"
            aria-label={`${newBelow} new ${newBelow === 1 ? 'message' : 'messages'}, scroll to ${newBelow === 1 ? 'it' : 'them'}`}
            onClick={jumpToNewest}
          >
            <ArrowDownIcon /> {newBelow} new {newBelow === 1 ? 'message' : 'messages'}
          </Button>
        ) : null}
      </div>

      <output aria-live="polite" className="sr-only block">
        {announcement}
      </output>

      <MessageComposer
        recipientName={own ? 'yourself' : name}
        onSend={(outgoing) => {
          void send({ ...outgoing, replyTo: replyTo ? quoteOf(replyTo) : undefined });
          setReplyTo(null);
        }}
        // Nobody is there to be told that the writer of their own notes is typing.
        onTyping={own ? undefined : (isTyping) => setTyping(conversation.id, isTyping)}
        replyingTo={
          replyTo
            ? {
                id: replyTo.id,
                name:
                  replyTo.senderId === me.id
                    ? 'yourself'
                    : (memberById(conversation, replyTo.senderId)?.user.name ?? 'a former member'),
                text: replyQuoteText(quoteOf(replyTo), replyTo),
              }
            : null
        }
        onCancelReply={() => setReplyTo(null)}
      />
    </div>
  );
}

/** How long the ring stays on a message the thread was taken to. */
const FLASH_MS = 1600;

/**
 * Brings a loaded message into the middle of the log and rings it for a moment; false when the
 * log does not hold it. The ring is a mark on the row, not state: it is a passing visual, and
 * the row may be reached from an effect once its page arrives.
 */
function revealMessage(log: HTMLElement | null, id: string): boolean {
  const row = log?.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
  if (!row) return false;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  row.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  row.dataset.flashed = '';
  window.setTimeout(() => delete row.dataset.flashed, FLASH_MS);
  return true;
}

type MessageListProps = {
  messages: ThreadMessage[];
  meId: string;
  conversation: Conversation;
  onRetry: (message: ThreadMessage) => void;
  onReply: (message: ThreadMessage) => void;
  /** Go to a message, loaded or not (a quote's original). */
  onJump: (messageId: string) => void;
  pinnedId: string | null;
  /** Pin a message, or with `null` take the pin off (R24); absent when the viewer may not. */
  onPin?: (messageId: string | null) => void;
};

const isSystem = (message: ThreadMessage | undefined): boolean => message?.kind === 'system';

const sizeOf = (image: StoredImage) => ({ width: image.width, height: image.height });

/** Up to this many emoji, a message of emoji only goes without its bubble. */
const BARE_EMOJI_MAX = 3;

function MessageList({
  messages,
  meId,
  conversation,
  onRetry,
  onReply,
  onJump,
  pinnedId,
  onPin,
}: MessageListProps) {
  const queryClient = useQueryClient();
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const deleteMessage = useDeleteMessage(conversation.id);
  const editMessage = useEditMessage(conversation.id);
  const react = useReactToMessage(conversation.id);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // A press-and-hold on a bubble opens the reaction picker over it, as native apps do.
  const [pressed, setPressed] = useState<{ id: string; element: HTMLElement } | null>(null);
  // The viewer pages through every picture of the loaded thread, oldest first, a message's
  // pictures in their order; it follows the message on screen (and the place in it), so history
  // loading in above does not swap the picture.
  const [viewing, setViewing] = useState<{ id: string; index: number } | null>(null);
  const pictures = useMemo(
    () =>
      messages.flatMap((m) =>
        m.images.map((image, index) => ({ id: m.id, index, senderId: m.senderId, image })),
      ),
    [messages],
  );
  const pictureImages = useMemo<StoredImage[]>(() => pictures.map((p) => p.image), [pictures]);
  const viewingIndex = viewing
    ? pictures.findIndex((p) => p.id === viewing.id && p.index === viewing.index)
    : -1;
  const lastMine = messages.findLast(
    (m) => m.senderId === meId && !m.status && m.kind === 'user' && m.deletedAt === null,
  );
  const seen = lastMine ? seenText(conversation, meId, lastMine.createdAt) : null;
  const showSeenOn = seen ? lastMine?.id : undefined;
  const isGroup = conversation.kind === 'group';
  const senderName = (userId: string) =>
    memberById(conversation, userId)?.user.name ?? 'A former member';
  const sentByOf = (userId: string) => (userId === meId ? 'you' : senderName(userId));

  const confirmDelete = () => {
    if (!deleting) return;
    deleteMessage.mutate(deleting, {
      onSuccess: (message) => replaceMessage(queryClient, message),
      onError: (error) =>
        toast.error(isApiClientError(error) ? error.message : 'Could not delete the message'),
    });
    setDeleting(null);
  };

  const saveEdit = (messageId: string, content: string) =>
    editMessage.mutate(
      { messageId, content },
      {
        onSuccess: () => setEditing(null),
        onError: (error) =>
          toast.error(isApiClientError(error) ? error.message : 'Could not save the message'),
      },
    );

  return (
    <ol className="flex flex-col gap-0.5">
      {messages.map((message, index) => {
        const previous = messages[index - 1];
        const next = messages[index + 1];
        const mine = message.senderId === meId;
        const sentBy = sentByOf(message.senderId);
        const newDay = !previous || !dayjs(previous.createdAt).isSame(message.createdAt, 'day');
        if (message.kind === 'system') {
          return (
            <li key={message.id} className="flex flex-col items-center">
              {newDay ? (
                <div className="text-muted-foreground my-3 w-full text-center text-xs font-medium">
                  {formatDayLabel(message.createdAt)}
                </div>
              ) : null}
              <p
                className="text-muted-foreground my-1.5 max-w-[85%] text-center text-xs"
                title={formatDateTime(message.createdAt)}
              >
                {message.system ? systemLineText(message.system, conversation, meId) : null}
              </p>
            </li>
          );
        }
        // System lines break a run of messages from one person, like a day does.
        const startOfRun = newDay || isSystem(previous) || previous?.senderId !== message.senderId;
        const endOfGroup =
          !next ||
          isSystem(next) ||
          next.senderId !== message.senderId ||
          dayjs(next.createdAt).diff(message.createdAt) > GROUP_GAP_MS;
        const deleted = message.deletedAt !== null;
        // Persisted and still there: anyone may react to it; its sender may edit or delete it.
        const settled = !deleted && !message.status;
        const canManage = mine && settled;
        const isEditing = editing === message.id;
        const reactions = settled ? reactionSummaryOf(message.reactions, meId) : null;
        const onReact = (type: ReactionType | null) => react.mutate({ message, type });
        // What "Download" saves: the one picture, or every picture of the pile.
        const saved = settled ? message.images.map((image) => image.url) : [];
        const saveLabel = saved.length > 1 ? 'Download pictures' : 'Download picture';
        // Text under pictures or a post is a caption, inset like the attachment above it.
        const captioned = message.images.length > 0 || message.sharedPost !== null;
        // A few emoji and nothing else stand on their own, large and without the bubble, as in
        // other chat apps; a reply (its quote needs the frame) or a failed send keeps it.
        const emoji =
          !deleted &&
          !isEditing &&
          !captioned &&
          message.replyTo === null &&
          message.story === null &&
          message.status !== 'failed' &&
          isEmojiOnly(message.content)
            ? emojiCount(message.content)
            : 0;
        const bare = emoji > 0 && emoji <= BARE_EMOJI_MAX;
        // Under the emojis of a press-and-hold: what the hover toolbar and its menu offer.
        const reply = message.replyTo;
        const pressActions: PressAction[] = [
          ...(settled
            ? [{ label: 'Reply', icon: <ReplyIcon />, onSelect: () => onReply(message) }]
            : []),
          ...(saved.length > 0
            ? [
                {
                  label: saveLabel,
                  icon: <DownloadIcon />,
                  onSelect: () => void savePictures(saved),
                },
              ]
            : []),
          ...(settled && onPin
            ? [
                message.id === pinnedId
                  ? { label: 'Unpin message', icon: <PinOffIcon />, onSelect: () => onPin(null) }
                  : {
                      label: 'Pin message',
                      icon: <PinIcon />,
                      onSelect: () => onPin(message.id),
                    },
              ]
            : []),
          ...(canManage && !message.voice
            ? [
                {
                  label: 'Edit message',
                  icon: <PencilIcon />,
                  onSelect: () => setEditing(message.id),
                },
              ]
            : []),
          ...(canManage
            ? [
                {
                  label: 'Delete message',
                  icon: <Trash2Icon />,
                  destructive: true,
                  onSelect: () => setDeleting(message.id),
                },
              ]
            : []),
        ];
        return (
          <li
            key={message.id}
            data-message-id={message.id}
            className={cn('group flex flex-col', mine ? 'items-end' : 'items-start')}
          >
            <span className="sr-only">{mine ? 'You' : senderName(message.senderId)}: </span>
            {newDay ? (
              <div className="text-muted-foreground my-3 w-full text-center text-xs font-medium">
                {formatDayLabel(message.createdAt)}
              </div>
            ) : null}
            {isGroup && !mine && startOfRun ? (
              <p className="text-muted-foreground mb-0.5 ml-1 text-xs">
                {firstName(senderName(message.senderId))}
              </p>
            ) : null}
            {/* The full width, not shrink-wrapped: the bubble's 78% is of the thread. Around a
                bubble without a toolbar beside it (touch screens, a message on its way) the row
                was the bubble's own width, and short messages became a column of letters. */}
            <div className={cn('flex w-full items-center gap-1', mine && 'flex-row-reverse')}>
              <LongPressArea
                title={formatDateTime(message.createdAt)}
                data-emoji-only={bare ? '' : undefined}
                onLongPress={(element) => {
                  if (settled) setPressed({ id: message.id, element });
                }}
                className={cn(
                  'max-w-[78%] rounded-2xl break-words whitespace-pre-wrap',
                  bare
                    ? cn('px-0.5', emoji === 1 ? 'text-5xl/tight' : 'text-4xl/tight')
                    : cn(
                        'text-[15px]/5',
                        captioned ? 'p-1' : message.voice ? 'px-2 py-1.5' : 'px-3.5 py-2',
                        deleted
                          ? 'text-muted-foreground border border-dashed bg-transparent italic'
                          : mine
                            ? 'bg-primary text-primary-foreground rounded-br-md'
                            : 'bg-muted rounded-bl-md',
                      ),
                  isEditing && 'w-[78%]',
                  message.status === 'sending' && 'opacity-70',
                  message.status === 'failed' && 'bg-destructive/15 text-foreground',
                  // The mark `revealMessage` leaves on the row of a message the thread was taken to.
                  'group-data-flashed:ring-primary group-data-flashed:ring-offset-card group-data-flashed:ring-2 group-data-flashed:ring-offset-2',
                )}
              >
                {deleted ? <span className="block">Message deleted</span> : null}
                {reply && !deleted ? (
                  <ReplyQuote
                    reply={reply}
                    loaded={'id' in reply ? byId.get(reply.id) : undefined}
                    senderName={(id) => (id === meId ? 'You' : senderName(id))}
                    mine={mine}
                    inset={captioned}
                    onJump={onJump}
                  />
                ) : null}
                {message.story && !deleted ? (
                  <StoryQuote story={message.story} mine={mine} />
                ) : null}
                {message.images.length > 0 ? (
                  <MessagePictures
                    images={message.images}
                    sentBy={sentBy}
                    onOpen={(place) => setViewing({ id: message.id, index: place })}
                  />
                ) : null}
                {message.sharedPost ? <SharedPostCard post={message.sharedPost} /> : null}
                {message.voice && !deleted ? (
                  <VoiceNote
                    id={message.id}
                    conversationId={conversation.id}
                    voice={message.voice}
                    disabled={message.status === 'sending'}
                  />
                ) : null}
                {isEditing ? (
                  <div className={cn('text-foreground', captioned && 'px-2.5 pt-1.5 pb-1')}>
                    <InlineEditor
                      initial={message.content}
                      maxLength={MESSAGE_MAX_LENGTH}
                      label="Edit message"
                      pending={
                        editMessage.isPending && editMessage.variables?.messageId === message.id
                      }
                      submitOnEnter
                      onSave={(content) => saveEdit(message.id, content)}
                      onCancel={() => setEditing(null)}
                    />
                  </div>
                ) : message.content ? (
                  <RichText
                    as="span"
                    text={message.content}
                    className={cn('block', captioned && 'px-2.5 pt-1.5 pb-1')}
                    linkClassName={mine ? 'text-primary-foreground underline' : undefined}
                  />
                ) : null}
              </LongPressArea>
              {settled ? (
                // Fine pointers: shown while the row is hovered, holds keyboard focus or has a
                // menu open. Touch screens: not there at all, the press-and-hold is the way in.
                <div className="pointer-coarse:hidden flex shrink-0 items-center opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 has-[[data-state=open]]:opacity-100">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Reply"
                    className="text-muted-foreground hover:text-foreground rounded-full"
                    onClick={() => onReply(message)}
                  >
                    <ReplyIcon />
                  </Button>
                  <ReactionPicker
                    mine={reactions?.mine ?? null}
                    onReact={onReact}
                    align={mine ? 'end' : 'start'}
                    pressedOn={pressed?.id === message.id ? pressed.element : null}
                    onClose={() => setPressed(null)}
                    actions={pressActions}
                  />
                  {saved.length > 0 ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={saveLabel}
                      className="text-muted-foreground hover:text-foreground rounded-full"
                      onClick={() => void savePictures(saved)}
                    >
                      <DownloadIcon />
                    </Button>
                  ) : null}
                  {canManage || onPin ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Message options"
                          className="text-muted-foreground"
                        >
                          <MoreHorizontalIcon />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align={mine ? 'end' : 'start'}>
                        {onPin ? (
                          message.id === pinnedId ? (
                            <DropdownMenuItem onSelect={() => onPin(null)}>
                              <PinOffIcon /> Unpin message
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem onSelect={() => onPin(message.id)}>
                              <PinIcon /> Pin message
                            </DropdownMenuItem>
                          )
                        ) : null}
                        {canManage && !message.voice ? (
                          <DropdownMenuItem onSelect={() => setEditing(message.id)}>
                            <PencilIcon /> Edit message
                          </DropdownMenuItem>
                        ) : null}
                        {canManage ? (
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => setDeleting(message.id)}
                          >
                            <Trash2Icon /> Delete message
                          </DropdownMenuItem>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
              ) : null}
            </div>
            {reactions && reactions.total > 0 ? (
              <ReactionBar
                summary={reactions}
                onReact={onReact}
                picker={false}
                className={cn('mt-0.5', mine ? 'mr-1 justify-end' : 'ml-1')}
              />
            ) : null}
            {message.status === 'failed' ? (
              <p className="text-destructive mt-0.5 text-xs">
                Not sent.{' '}
                <button type="button" className="underline" onClick={() => onRetry(message)}>
                  Retry
                </button>
              </p>
            ) : endOfGroup || message.id === showSeenOn || message.editedAt ? (
              <p className="text-muted-foreground mt-0.5 text-xs">
                {message.status === 'sending' ? 'Sending…' : formatTime(message.createdAt)}
                {message.editedAt ? (
                  <>
                    {' · '}
                    <EditedMarker
                      editedAt={message.editedAt}
                      queryKey={queryKeys.revisions.message(message.id)}
                      fetchRevisions={(options) =>
                        fetchMessageRevisions(conversation.id, message.id, options)
                      }
                    />
                  </>
                ) : null}
                {message.id === showSeenOn ? ` · ${seen}` : ''}
              </p>
            ) : null}
          </li>
        );
      })}
      <AlertDialog open={deleting !== null} onOpenChange={(next) => !next && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this message?</AlertDialogTitle>
            <AlertDialogDescription>
              It is removed for everyone in the conversation. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} disabled={deleteMessage.isPending}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Lightbox
        images={pictureImages}
        index={viewingIndex === -1 ? null : viewingIndex}
        onIndexChange={(next) => {
          const shown = next === null ? undefined : pictures[next];
          setViewing(shown ? { id: shown.id, index: shown.index } : null);
        }}
        title="Pictures in this conversation"
        alt={(index) => `Sent by ${sentByOf(pictures[index]?.senderId ?? '')}`}
      />
    </ol>
  );
}

type ReplyQuoteProps = {
  reply: ReplyRef;
  /** The original as the thread has it loaded, which wins over the server's quote. */
  loaded: ThreadMessage | undefined;
  senderName: (userId: string) => string;
  mine: boolean;
  /** Above a picture or a post, inside the bubble's narrow padding. */
  inset: boolean;
  onJump: (messageId: string) => void;
};

/** The answered message above a reply; pressing it scrolls to the original and rings it. */
function ReplyQuote({ reply, loaded, senderName, mine, inset, onJump }: ReplyQuoteProps) {
  const frame = cn(
    'mb-1 block w-full rounded-lg border-l-4 px-2.5 py-1 text-left text-xs',
    mine
      ? 'bg-primary-foreground/15 border-primary-foreground/60'
      : 'bg-background/70 border-primary/60',
    inset && 'mx-1 mt-1 w-[calc(100%-0.5rem)]',
  );
  if (!('id' in reply)) {
    return <span className={cn(frame, 'italic opacity-80')}>Original message unavailable</span>;
  }
  const who = senderName(reply.senderId);
  const text = replyQuoteText(reply, loaded);
  return (
    <button
      type="button"
      // A tap jumps to the original; a hold is the reply's own (reactions, options).
      data-long-press=""
      // The visible words are the name ("Reply to" read before them): the spaces between the
      // parts are for that name and collapse between the blocks on screen.
      className={cn(
        frame,
        'whitespace-normal',
        'focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none',
      )}
      onClick={() => onJump(reply.id)}
    >
      <span className="sr-only">Reply to</span> <span className="block font-semibold">{who}</span>{' '}
      <span className="line-clamp-2 block opacity-90">{text}</span>
    </button>
  );
}

function ThreadSkeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      <Skeleton className="h-9 w-2/5 rounded-2xl" />
      <Skeleton className="ml-auto h-9 w-1/2 rounded-2xl" />
      <Skeleton className="h-14 w-3/5 rounded-2xl" />
      <Skeleton className="ml-auto h-9 w-1/3 rounded-2xl" />
    </div>
  );
}
