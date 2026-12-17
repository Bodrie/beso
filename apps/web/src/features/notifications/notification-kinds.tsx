import { NOTIFICATION_KINDS, type NotificationKind } from '@beso/shared';
import { useId } from 'react';
import { useCurrentUser } from '@/features/auth/current-user';
import { Preference } from '@/features/settings/preference';
import { useUpdateSettings } from '@/features/settings/use-settings';

const KINDS: Record<NotificationKind, { label: string; description: string }> = {
  likes: {
    label: 'Likes and reactions',
    description: 'Someone likes your post or reacts to your comment.',
  },
  comments: {
    label: 'Comments and replies',
    description: 'Someone comments on your post or answers your comment.',
  },
  follows: {
    label: 'New followers',
    description: 'Someone follows you, or joins through your invite.',
  },
  mentions: { label: 'Mentions', description: 'Someone mentions you in a post or a comment.' },
  reposts: { label: 'Reposts and quotes', description: 'Someone reposts or quotes your post.' },
  badges: { label: 'Badges', description: 'You earn a badge. Off, you still earn them, quietly.' },
  polls: { label: 'Polls', description: 'A poll you asked or voted in has closed.' },
  games: {
    label: 'Games',
    description: 'Someone invites you to a game, it is your move, or a game has ended.',
  },
};

/**
 * Settings → Notifications: what the member is told about, a switch per kind (R25). A kind
 * switched off is not written at all, so it is neither under the bell nor pushed.
 */
export function NotificationKinds() {
  const me = useCurrentUser();
  const update = useUpdateSettings();
  const id = useId();
  const off = me.settings.notificationsOff;
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-5">
      <div className="space-y-1">
        <h3 id={`${id}-title`} className="text-sm font-semibold">
          What you are told about
        </h3>
        <p className="text-muted-foreground text-sm">
          Switched off, it is not listed under the bell and nothing is pushed for it.
        </p>
      </div>
      {NOTIFICATION_KINDS.map((kind) => (
        <Preference
          key={kind}
          id={`${id}-${kind}`}
          label={KINDS[kind].label}
          description={KINDS[kind].description}
          checked={!off.includes(kind)}
          onCheckedChange={(checked) =>
            update.mutate({
              notificationsOff: checked ? off.filter((name) => name !== kind) : [...off, kind],
            })
          }
        />
      ))}
    </section>
  );
}
