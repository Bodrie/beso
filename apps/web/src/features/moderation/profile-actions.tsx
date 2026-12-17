import type { UserPublic } from '@beso/shared';
import {
  BanIcon,
  ChessKnightIcon,
  FlagIcon,
  MoreHorizontalIcon,
  UserMinusIcon,
  VolumeOffIcon,
  VolumeXIcon,
} from 'lucide-react';
import { Suspense, lazy, useRef, useState } from 'react';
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
import { useRemoveFollower } from '@/features/users/use-remove-follower';
import { ReportDialog } from './report-dialog';
import { useBlock, useMute, useUnmute } from './use-moderation';

// The invitation to a game (ADR 0032) loads when it is asked for.
const ChallengeDialog = lazy(() => import('@/features/games/challenge-dialog'));

/**
 * Mute, block and report, on someone else's profile (ADR 0016), and taking them off one's own
 * followers without a block (R20).
 */
export function ProfileActions({ user }: { user: UserPublic }) {
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [inviting, setInviting] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const block = useBlock();
  const mute = useMute();
  const unmute = useUnmute();
  const removeFollower = useRemoveFollower();
  const focusTrigger = () => triggerRef.current?.focus();

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={triggerRef} variant="outline" size="icon" aria-label="Profile options">
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setInviting(true)}>
            <ChessKnightIcon /> Invite to a game
          </DropdownMenuItem>
          {user.followsMe ? (
            <DropdownMenuItem onSelect={() => setConfirmRemove(true)}>
              <UserMinusIcon /> Remove this follower
            </DropdownMenuItem>
          ) : null}
          {user.muted ? (
            <DropdownMenuItem onSelect={() => unmute.mutate(user)}>
              <VolumeXIcon /> Unmute @{user.username}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => mute.mutate(user)}>
              <VolumeOffIcon /> Mute @{user.username}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setReporting(true)}>
            <FlagIcon /> Report @{user.username}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirmBlock(true)}>
            <BanIcon /> Block @{user.username}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirmBlock} onOpenChange={setConfirmBlock}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            focusTrigger();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Block @{user.username}?</AlertDialogTitle>
            <AlertDialogDescription>
              You will not see each other&apos;s posts, comments or messages, neither of you can
              follow or write to the other, and any follows between you are removed. You can unblock
              them from Settings.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => block.mutate(user)}
            >
              Block
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            focusTrigger();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Remove @{user.username} from your followers?</AlertDialogTitle>
            <AlertDialogDescription>
              Your posts leave their feed. They are not told, and they can follow you again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => removeFollower.mutate(user)}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ReportDialog
        target={{ type: 'user', id: user.id }}
        open={reporting}
        onOpenChange={setReporting}
        returnFocusTo={focusTrigger}
      />
      {inviting ? (
        <Suspense fallback={null}>
          <ChallengeDialog open onOpenChange={setInviting} opponent={user} />
        </Suspense>
      ) : null}
    </>
  );
}
