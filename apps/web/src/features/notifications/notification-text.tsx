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
