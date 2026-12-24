import { type ReactNode, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { UserAvatar } from '@/components/user-avatar';
import { useCurrentUser } from '@/features/auth/current-user';
import { OWN_NOTES_HINT, ownName } from './conversation-display';
import { PeoplePicker } from './people-picker';

/**
 * Pick a person to write to; opens the direct thread with them. The viewer comes first, above
 * the search: their notes to themselves are a chat like the others (ADR 0009 amendment
 * 2026-12-22).
 */
export function NewMessageDialog({ children }: { children: ReactNode }) {
  const me = useCurrentUser();
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  // Picking someone opens their thread; focus belongs there, not back on the trigger.
  const navigated = useRef(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const openThreadWith = (username: string) => {
    navigated.current = true;
    setOpen(false);
    void navigate(`/messages/with/${username}`);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        className="sm:max-w-md"
        // Typing a name stays the first thing one can do: the row above the search is one's own.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (navigated.current) event.preventDefault();
          navigated.current = false;
        }}
      >
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>Who do you want to write to?</DialogDescription>
        </DialogHeader>
        <button
          type="button"
          className="hover:bg-muted flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left"
          onClick={() => openThreadWith(me.username)}
        >
          <UserAvatar user={me} size="lg" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{ownName(me.name)}</span>
            <span className="text-muted-foreground block truncate text-xs">{OWN_NOTES_HINT}</span>
          </span>
        </button>
        <PeoplePicker
          searchLabel="Search people to message"
          inputRef={searchRef}
          onPick={(user) => openThreadWith(user.username)}
        />
      </DialogContent>
    </Dialog>
  );
}
