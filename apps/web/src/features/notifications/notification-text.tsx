import { NOTIFICATION_PHRASES, type Notification, notificationLink } from '@beso/shared';
import { achievementSentence } from '@beso/shared/achievements';
import { Fragment } from 'react';
import { Link } from 'react-router';
import { Excerpt } from '@/features/activities/activity-text';
import { UserLink } from '@/components/user-link';

/**
 * One sentence per notification: the actor linked, the words from `NOTIFICATION_PHRASES` (the
 * push notification reads the same, ADR 0022) and the excerpt leading to the subject. A badge
 * has no actor: its sentence names the badge and leads to the member's Badges tab. The end of
 * the member's own poll has none either: its `own` words, then the poll's excerpt.
 */
export function NotificationText({ notification }: { notification: Notification }) {
  if (notification.type === 'ACHIEVEMENT_EARNED') {
    return (
      <Link to={notificationLink(notification)} className="hover:underline">
        {achievementSentence(notification.achievementKey)}
      </Link>
    );
  }
  if (notification.game && notification.actor) {
    return <GameText notification={notification} actor={notification.actor} />;
  }
  const { phrase, quotes, own } = NOTIFICATION_PHRASES[notification.type];
  const quoted = quotes === null ? null : notification[quotes];
  return (
    <>
      {notification.actor ? (
        <>
          <People notification={notification} /> {phrase}
        </>
      ) : (
        (own ?? phrase)
      )}
      {quoted ? (
        <>
          : <Excerpt text={quoted.excerpt} to={notificationLink(notification)} />
        </>
      ) : null}
    </>
  );
}

/**
 * A game (ADR 0032): the shared words, and a link that says where it leads. A game that is over
 * is told by how it went for the member, which the push cannot know to put so well.
 */
function GameText({
  notification,
  actor,
}: {
  notification: Notification;
  actor: NonNullable<Notification['actor']>;
}) {
  const to = notificationLink(notification);
  const link = (words: string) => (
    <Link to={to} className="text-muted-foreground hover:underline">
      {words}
    </Link>
  );
  const outcome = notification.type === 'GAME_ENDED' ? notification.game?.outcome : null;
  if (outcome === 'won') {
    return (
      <>
        You won your game against <UserLink user={actor} />: {link('see the game')}
      </>
    );
  }
  if (outcome === 'lost') {
    return (
      <>
        <UserLink user={actor} /> won the game against you: {link('see the game')}
      </>
    );
  }
  if (outcome === 'drawn') {
    return (
      <>
        Your game with <UserLink user={actor} /> ended in a draw: {link('see the game')}
      </>
    );
  }
  return (
    <>
      <UserLink user={actor} /> {NOTIFICATION_PHRASES[notification.type].phrase}:{' '}
      {link(notification.type === 'GAME_INVITED' ? 'answer the invitation' : 'open the game')}
    </>
  );
}

/**
 * Who did it (R25): the last person first, then the others the list folded in with them:
 * "Ann and Bob", "Ann, Bob and Cy", and past the names it carries "Ann, Bob and 3 others".
 */
function People({ notification }: { notification: Notification }) {
  const { actor, others, otherActors } = notification;
  if (!actor) return null;
  // Everyone by name when the names cover them; otherwise one name and the rest as a number.
  const named = others <= otherActors.length ? otherActors : otherActors.slice(0, 1);
  const rest = others - named.length;
  return (
    <>
      <UserLink user={actor} />
      {named.map((person, index) => (
        <Fragment key={person.id}>
          {rest === 0 && index === named.length - 1 ? ' and ' : ', '}
          <UserLink user={person} />
        </Fragment>
      ))}
      {rest > 0 ? ` and ${rest} ${rest === 1 ? 'other' : 'others'}` : null}
    </>
  );
}
