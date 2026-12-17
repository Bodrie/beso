import type { UserSummary } from '@beso/shared';
import {
  DEFAULT_GAME_PACE,
  GAME_PACES,
  GAME_PACE_KEYS,
  type GamePace,
  type GameVisibility,
  paceLabel,
} from '@beso/shared/games';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { UserAvatar } from '@/components/user-avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { PeoplePicker } from '@/features/chat/people-picker';
import { inviteToGame } from '@/lib/api/games';
import { VISIBILITY_LABELS } from './game-text';
import { useGameAction } from './use-games';

const PLAYS = [
  { value: 'random', label: 'Whichever the coin says' },
  { value: 'first', label: 'White' },
  { value: 'second', label: 'Black' },
] as const;
type Plays = (typeof PLAYS)[number]['value'];
const paces = (mode: 'correspondence' | 'live'): GamePace[] =>
  GAME_PACE_KEYS.filter((key) => GAME_PACES[key].mode === mode);
/** The default first, then wider, then narrower. */
const WATCHERS: GameVisibility[] = ['followers', 'public', 'players'];

const radio = 'flex items-center gap-2 text-sm';
const group = 'space-y-1.5';
const legend = 'text-sm font-medium';

type ChallengeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whom to invite, when the dialog was opened from that member's profile. */
  opponent?: UserSummary;
};

/**
 * An invitation to a game of chess (ADR 0032): whom, at what pace, in which colour and who may
 * watch. The other member answers it; until then nothing is on the board.
 */
export default function ChallengeDialog({ open, onOpenChange, opponent }: ChallengeDialogProps) {
  const id = useId();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<UserSummary | null>(opponent ?? null);
  const [pace, setPace] = useState<GamePace>(DEFAULT_GAME_PACE);
  const [plays, setPlays] = useState<Plays>('random');
  const [visibility, setVisibility] = useState<GameVisibility>('followers');
  const invite = useGameAction(inviteToGame, {
    failed: 'Could not send the invitation',
    onDone: (game) => {
      onOpenChange(false);
      void navigate(`/games/${game.id}`);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Invite to a game of chess</DialogTitle>
          <DialogDescription>
            They get an invitation to answer. By correspondence you each move when you have a
            moment; a live game is for when you are both here.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (picked) invite.mutate({ opponentId: picked.id, pace, plays, visibility });
          }}
        >
          {picked ? (
            <div className="flex items-center gap-3 rounded-lg border p-2">
              <UserAvatar user={picked} size="lg" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{picked.name}</span>
                <span className="text-muted-foreground block truncate text-xs">
                  @{picked.username}
                </span>
              </span>
              {opponent ? null : (
                <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(null)}>
                  Change
                </Button>
              )}
            </div>
          ) : (
            <PeoplePicker
              purpose="other"
              searchLabel="Search for someone to play"
              onPick={setPicked}
              focusOnMount
            />
          )}

          <fieldset className={group}>
            <legend className={legend}>By correspondence</legend>
            {paces('correspondence').map((key) => (
              <label key={key} className={radio}>
                <input
                  type="radio"
                  name={`${id}-pace`}
                  checked={pace === key}
                  onChange={() => setPace(key)}
                  className="accent-primary size-4"
                />
                {paceLabel(GAME_PACES[key])}
              </label>
            ))}
          </fieldset>
          <fieldset className={group}>
            <legend className={legend}>Live, with a clock each</legend>
            {paces('live').map((key) => (
              <label key={key} className={radio}>
                <input
                  type="radio"
                  name={`${id}-pace`}
                  checked={pace === key}
                  onChange={() => setPace(key)}
                  className="accent-primary size-4"
                />
                {paceLabel(GAME_PACES[key])}
              </label>
            ))}
          </fieldset>
          <fieldset className={group}>
            <legend className={legend}>You play</legend>
            {PLAYS.map((option) => (
              <label key={option.value} className={radio}>
                <input
                  type="radio"
                  name={`${id}-plays`}
                  checked={plays === option.value}
                  onChange={() => setPlays(option.value)}
                  className="accent-primary size-4"
                />
                {option.label}
              </label>
            ))}
          </fieldset>
          <fieldset className={group}>
            <legend className={legend}>Who can watch</legend>
            {WATCHERS.map((value) => (
              <label key={value} className={radio}>
                <input
                  type="radio"
                  name={`${id}-visibility`}
                  checked={visibility === value}
                  onChange={() => setVisibility(value)}
                  className="accent-primary size-4"
                />
                {VISIBILITY_LABELS[value]}
              </label>
            ))}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!picked || invite.isPending}>
              Send invitation
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
