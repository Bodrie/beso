import type { Conversation, Message } from '@beso/shared';
import { PinIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/features/auth/current-user';
import { firstName } from '@/lib/names';
import { memberById, messagePreview } from './conversation-display';
import { usePin, usePinnedMessage } from './use-chat-extras';

type PinnedBarProps = {
  conversation: Conversation;
  /** The pinned message as the thread has it, when it has loaded that far. */
  loaded: Message | undefined;
  /** Either side of a direct chat, a group's admins. */
  canUnpin: boolean;
  onOpen: (messageId: string) => void;
};

/**
 * The one pinned message of a chat (R24), under the header: who said it and how it starts.
 * Pressing it goes to the message in the thread, loading back to it when needed.
 */
export function PinnedBar({ conversation, loaded, canUnpin, onOpen }: PinnedBarProps) {
  const me = useCurrentUser();
  const pin = usePin(conversation.id);
  const pinned = usePinnedMessage(conversation.id, conversation.pinnedMessageId, loaded);
  if (!pinned) return null;
  const sender =
    pinned.senderId === me.id
      ? 'You'
      : firstName(memberById(conversation, pinned.senderId)?.user.name ?? 'A former member');
  return (
    <div className="bg-muted/40 flex items-center gap-1 border-b px-2 py-1">
      <button
        type="button"
        className="hover:bg-muted focus-visible:outline-ring flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-sm focus-visible:outline-2"
        onClick={() => onOpen(pinned.id)}
      >
        <PinIcon className="text-primary size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          <span className="sr-only">Pinned message. </span>
          <span className="font-medium">{sender}: </span>
          {messagePreview(pinned, conversation, me.id)}
        </span>
      </button>
      {canUnpin ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Unpin message"
          disabled={pin.isPending}
          onClick={() => pin.mutate(null)}
        >
          <XIcon />
        </Button>
      ) : null}
    </div>
  );
}
