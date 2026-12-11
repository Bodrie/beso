import { APP_NAME, type Activity } from '@beso/shared';
import { Link } from 'react-router';
import { UserLink } from '@/components/user-link';

/** The quoted text, leading to the post (and to the comment on it) when there is one to open. */
export function Excerpt({ text, to }: { text: string; to: string | null }) {
  return to ? (
    <Link to={to} className="text-muted-foreground hover:underline">
      “{text}”
    </Link>
  ) : (
    <span className="text-muted-foreground">“{text}”</span>
  );
}

const postLink = (activity: Activity): string | null =>
  activity.post ? `/p/${activity.post.id}` : null;
const commentLink = (activity: Activity): string | null =>
  activity.post && activity.comment
    ? `/p/${activity.post.id}?comment=${activity.comment.id}`
    : postLink(activity);

/** One sentence describing an activity, with the people in it linked. */
export function ActivityText({ activity }: { activity: Activity }) {
  const actor = <UserLink user={activity.actor} />;
  switch (activity.type) {
    case 'POST_CREATED':
      return (
        <>
          {actor} published a post
          {activity.post ? (
            <>
              : <Excerpt text={activity.post.excerpt} to={postLink(activity)} />
            </>
          ) : null}
        </>
      );
    case 'COMMENT_CREATED':
      return (
        <>
          {actor} commented
          {activity.comment ? (
            <>
              : <Excerpt text={activity.comment.excerpt} to={commentLink(activity)} />
            </>
          ) : null}
        </>
      );
    case 'POST_LIKED':
      return (
        <>
          {actor} liked a post
          {activity.post ? (
            <>
              : <Excerpt text={activity.post.excerpt} to={postLink(activity)} />
            </>
          ) : null}
        </>
      );
    case 'USER_FOLLOWED':
      return (
        <>
          {actor} started following{' '}
          {activity.targetUser ? <UserLink user={activity.targetUser} /> : 'someone'}
        </>
      );
    case 'POST_REPOSTED':
      return (
        <>
          {actor} reposted{' '}
          {activity.targetUser ? (
            <>
              <UserLink user={activity.targetUser} />
              ’s post
            </>
          ) : (
            'a post'
          )}
          {activity.post ? (
            <>
              : <Excerpt text={activity.post.excerpt} to={postLink(activity)} />
            </>
          ) : null}
        </>
      );
    case 'POST_QUOTED':
      return (
        <>
          {actor} quoted{' '}
          {activity.targetUser ? (
            <>
              <UserLink user={activity.targetUser} />
              ’s post
            </>
          ) : (
            'a post'
          )}
          {activity.post ? (
            <>
              : <Excerpt text={activity.post.excerpt} to={postLink(activity)} />
            </>
          ) : null}
        </>
      );
    case 'GAME_WON':
    case 'GAME_DRAWN': {
      // A game others may watch (ADR 0032); what was played is a plain word ("chess").
      const other = activity.targetUser ? <UserLink user={activity.targetUser} /> : 'someone';
      const game = activity.game ? (
        <Link to={`/games/${activity.game.id}`} className="text-muted-foreground hover:underline">
          {activity.game.type}
        </Link>
      ) : (
        'a game'
      );
      return activity.type === 'GAME_WON' ? (
        <>
          {actor} beat {other} at {game}
        </>
      ) : (
        <>
          {actor} and {other} drew at {game}
        </>
      );
    }
    case 'PROFILE_UPDATED':
      return <>{actor} updated their profile</>;
    case 'USER_REGISTERED':
      return (
        <>
          {actor} joined {APP_NAME}
        </>
      );
    default:
      return null;
  }
}
