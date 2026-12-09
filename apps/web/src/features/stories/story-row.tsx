import { type StoryGroup, inRowOrder } from '@beso/shared/stories';
import { cn } from 'cn';
import { PlusIcon } from 'lucide-react';
import { type ReactNode, Suspense, lazy, useState } from 'react';
import { UserAvatar } from '@/components/user-avatar';
import { useCurrentUser } from '@/features/auth/current-user';
import { firstName } from '@/lib/names';
import { showing, useStoryFeed } from './use-stories';

// Opened by a press: neither is needed to draw the row.
const StoryViewer = lazy(async () => ({ default: (await import('./story-viewer')).StoryViewer }));
const StoryComposer = lazy(async () => ({
  default: (await import('./story-composer')).StoryComposer,
}));

type StoryButtonProps = {
  /** The whole name of the control, for whoever does not see the ring. */
  label: string;
  /** The word under the picture. */
  caption: string;
  onClick: () => void;
  children: ReactNode;
};

function StoryButton({ label, caption, onClick, children }: StoryButtonProps) {
  return (
    <li className="shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        onClick={onClick}
        className="hover:bg-accent focus-visible:outline-ring flex w-[4.5rem] flex-col items-center gap-1.5 rounded-lg px-1 py-1.5 focus-visible:outline-2"
      >
        {children}
        <span className="w-full truncate text-center text-xs">{caption}</span>
      </button>
    </li>
  );
}

/**
 * A member's picture in the ring that says there is something to open: in colour while a story
 * of theirs is unopened, grey once all were seen (`.story-ring` in the stylesheet).
 */
export function StoryRing({ group, className }: { group: StoryGroup; className?: string }) {
  return (
    <span data-seen={group.seen} className={cn('story-ring inline-flex', className)}>
      {/* Without the badge ring: one ring at a time, and here it is the story's. */}
      <UserAvatar
        user={{ name: group.user.name, avatarUrl: group.user.avatarUrl }}
        size="lg"
        className="size-12"
      />
    </span>
  );
}

/**
 * The row above the feed (ADR 0026): a way to share a story, the viewer's own stories, and
 * those of the people they follow, unopened ones first. The order is the rule the API answers
 * in, applied again to the copy held here: a member whose last story was just watched moves
 * behind the unopened ones without waiting for the next read. Always there, so Home does not
 * jump when it has loaded; the viewer and the composer load when they are asked for.
 */
export function StoryRow() {
  const me = useCurrentUser();
  const feed = useStoryFeed();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const groups = inRowOrder(showing(feed.data?.items ?? []), me.id);
  const mine = groups.find((group) => group.user.id === me.id);
  const others = groups.filter((group) => group.user.id !== me.id);

  return (
    <section aria-label="Stories" className="bg-card min-h-[98px] rounded-xl border shadow-sm">
      <ul className="flex gap-1 overflow-x-auto p-2">
        <StoryButton label="New story" caption="New story" onClick={() => setComposing(true)}>
          <span className="relative inline-flex">
            <UserAvatar
              user={{ name: me.name, avatarUrl: me.avatarUrl }}
              size="lg"
              className="size-12"
            />
            <span className="bg-primary text-primary-foreground ring-card absolute -right-1 -bottom-1 inline-flex size-5 items-center justify-center rounded-full ring-2">
              <PlusIcon className="size-3.5" aria-hidden="true" />
            </span>
          </span>
        </StoryButton>
        {mine ? (
          <StoryButton
            label={`Your story, ${mine.stories.length === 1 ? '1 story' : `${mine.stories.length} stories`}`}
            caption="Your story"
            onClick={() => setOpenAt(me.id)}
          >
            <StoryRing group={mine} />
          </StoryButton>
        ) : null}
        {others.map((group) => (
          <StoryButton
            key={group.user.id}
            label={`${group.user.name}’s story, ${group.seen ? 'seen' : 'new'}`}
            caption={firstName(group.user.name)}
            onClick={() => setOpenAt(group.user.id)}
          >
            <StoryRing group={group} />
          </StoryButton>
        ))}
      </ul>
      {openAt ? (
        <Suspense fallback={null}>
          <StoryViewer
            key={openAt}
            groups={groups}
            startAt={openAt}
            onClose={() => setOpenAt(null)}
          />
        </Suspense>
      ) : null}
      {composing ? (
        <Suspense fallback={null}>
          <StoryComposer onClose={() => setComposing(false)} />
        </Suspense>
      ) : null}
    </section>
  );
}
