import {
  type Conversation,
  MESSAGE_SEARCH_MAX_LENGTH,
  MESSAGE_SEARCH_MIN_LENGTH,
} from '@beso/shared';
import { Loader2Icon, SearchIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCurrentUser } from '@/features/auth/current-user';
import { formatDateTime } from '@/lib/format';
import { flattenPages } from '@/lib/infinite';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { conversationName, memberById } from './conversation-display';
import { useMessageSearch } from './use-chat-extras';

type ThreadSearchDialogProps = {
  conversation: Conversation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A found message was chosen: the thread goes to it. */
  onPick: (messageId: string) => void;
};

/**
 * Search inside one chat (R24): the messages whose text contains the words, newest first.
 * Choosing one closes the dialog and takes the thread to it, however far back it is.
 */
export default function ThreadSearchDialog({
  conversation,
  open,
  onOpenChange,
  onPick,
}: ThreadSearchDialogProps) {
  const me = useCurrentUser();
  const [input, setInput] = useState('');
  const q = useDebouncedValue(input.trim(), 300);
  const search = useMessageSearch(conversation.id, q);
  const asked = q.length >= MESSAGE_SEARCH_MIN_LENGTH;
  const found = flattenPages(search.data);
  const senderOf = (userId: string) =>
    userId === me.id ? 'You' : (memberById(conversation, userId)?.user.name ?? 'A former member');
  const status = !asked
    ? ''
    : search.isPending
      ? 'Searching'
      : found.length === 0
        ? 'Nothing found'
        : `${found.length}${search.hasNextPage ? ' or more' : ''} ${found.length === 1 ? 'message' : 'messages'} found`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Search this chat</DialogTitle>
          <DialogDescription>
            Words from a message in {conversation.kind === 'direct' ? 'your chat with ' : ''}
            {conversationName(conversation, me.id)}.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <SearchIcon
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="Search this chat"
            placeholder="Search messages"
            autoComplete="off"
            maxLength={MESSAGE_SEARCH_MAX_LENGTH}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            className="pl-9"
          />
        </div>
        {/* Results change silently otherwise; one short line keeps a screen reader informed. */}
        <output className="sr-only block">{status}</output>
        {!asked ? (
          <p className="text-muted-foreground py-4 text-center text-sm">
            Type at least {MESSAGE_SEARCH_MIN_LENGTH} letters.
          </p>
        ) : search.isPending ? (
          <p className="text-muted-foreground flex items-center justify-center gap-2 py-4 text-sm">
            <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> Searching…
          </p>
        ) : search.isError ? (
          <p className="text-destructive py-4 text-center text-sm">Could not search this chat.</p>
        ) : found.length === 0 ? (
          <p className="text-muted-foreground py-4 text-center text-sm">
            No message contains “{q}”.
          </p>
        ) : (
          <>
            <ul aria-label="Messages found" className="max-h-80 space-y-1 overflow-y-auto">
              {found.map((message) => (
                <li key={message.id}>
                  <button
                    type="button"
                    className="hover:bg-muted focus-visible:outline-ring w-full rounded-lg px-2 py-2 text-left focus-visible:outline-2"
                    onClick={() => {
                      onOpenChange(false);
                      onPick(message.id);
                    }}
                  >
                    <span className="text-muted-foreground block text-xs">
                      <span className="text-foreground font-semibold">
                        {senderOf(message.senderId)}
                      </span>{' '}
                      · {formatDateTime(message.createdAt)}
                    </span>
                    <span className="line-clamp-2 text-sm break-words">{message.content}</span>
                  </button>
                </li>
              ))}
            </ul>
            {search.hasNextPage ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={search.isFetchingNextPage}
                onClick={() => void search.fetchNextPage()}
              >
                Show more
              </Button>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
