# 0026 – Stories: a picture or a few words for a day, read by the rule for posts, answered in the chat

Date: 2026-12-08 · Status: Accepted · Plan: `IMPLEMENTATION_PLAN.md` §7 (F8), §7a

## Context
A post is something a member stands behind for good. Stories are the lighter thing members
know from elsewhere: what I am up to today, gone tomorrow, seen by the people who already read
me, and answered privately. The plan (§7, decision P7) fixed the outline: pictures and text
only, visible to whoever can see the author's posts, a row above the feed for the people one
follows, the list of viewers for the author alone.

Four questions were open when it came to building it:

- **Video.** Every story feature has it, and this box cannot: transcoding on a shared i5, the
  storage, a home upload line, and the tunnel's terms for video on the free plan.
- **What "gone" means.** The badges count stories (ADR 0021: counting, never tallies), and a
  chat message can point at one. A row that vanishes takes the count with it.
- **Who reads one.** Blocks, mutes, suspensions (ADR 0016) and private accounts (ADR 0025)
  already answer that for posts; a second rule would drift from the first.
- **Answering one.** A reply to a story is a conversation between two people, and the app has
  exactly one place for those.

## Decision
- **A picture or words, never video.** `stories(id, user_id, image_key?, text?, background?,
  created_at, expires_at, cleared_at?)`. A story is a picture (an own upload of the new kind
  `story`, re-encoded like every upload and framed 9:16 at 1080 × 1920), words on one of six
  named grounds (`STORY_BACKGROUNDS`; the names are data, the colours are the stylesheet's, so
  both themes and the contrast are solved once), or a picture with a line under it. At most 200
  characters, at most twenty stories showing per member (`STORY_MAX_ACTIVE`). One upload is one
  story.
- **A day, then cleared, not deleted.** `expires_at` is 24 hours after the making. Every read
  asks `expires_at > now AND cleared_at IS NULL`, so a story is gone the second its day is over,
  whatever the jobs do. The frequent job then clears what the day left: one statement takes the
  picture's key, the words and the views away and stamps `cleared_at` (so a second run finds
  nothing), and afterwards the file is discarded. The row itself stays: it is what "Snapshots
  (10 stories)" counts, and it holds nothing but that there was a story and when. A story its
  author takes down, or an admin, is deleted whole.
- **Read by the rule for posts.** `VisibilityService.canRead(viewer, author)` decides, as it
  does for a post: one's own always, never across a block or a suspension, and a private
  account's only for its followers. Opening a story one may not read is a 404, the profile's
  list is empty. The row above the feed is narrower on purpose: the viewer's own stories and
  those of the people they follow, minus whom they muted (`silencedIds`).
- **The routes.**

  | | |
  |---|---|
  | `POST /stories` | `{ imageKey?, text?, background? }`; thirty a minute like posts |
  | `GET /stories/feed` | one group per member: the viewer's own first, then whoever has something unopened (newest first), then the rest |
  | `GET /users/:id/stories` | that member's group, for their profile; empty when closed |
  | `POST /stories/:id/view` | the viewer opened it; once each, never for one's own |
  | `GET /stories/:id/viewers` | who opened it, newest first; a 404 to everyone but the author |
  | `DELETE /stories/:id` | the author; `DELETE /admin/stories/:id` from the queue |

  A group is `{ user, stories, seen, canReply }`; a story says `seen` for the viewer and
  carries `views` for its author only (null to everyone else). The schemas are an entry of their
  own, `@beso/shared/stories`, so the web loads them with the story screens and not with the
  first paint.
- **Answered in the direct chat.** A reply or a reaction to a story is an ordinary message to
  its author that cites it: `storyId` on the send input, `messages.story_id` (SET NULL) and
  `cites_story`. It is accepted only in the direct conversation with the story's author, for a
  story that shows and that the sender may read, and it is words alone (a reaction is an emoji
  as the words). The message answers the story whole (`{ id, image, text, background,
  expiresAt }`), since both members of that chat can read it, and `{ unavailable: true }` once
  the day is over or the story was taken down. Who may write to whom stays the chat's rule
  (R23): a group says `canReply` so the viewer need not find out by trying.
- **Around it.** A story can be reported while it shows (`story` is a report target; the queue
  shows its words and its picture, since a story has no page, and offers "Delete story").
  Three badges: Today only (the first), Snapshots (10, 50) and Must-see (one story opened by
  20 members, checked when a view is made, because views go with the day). The export lists
  the member's stories and the views they made. Nobody is notified that someone shared a story,
  and nothing is pushed: the row is read when Home opens. (Amended 2026-12-09, below: the rows
  a new story belongs in are told to read themselves again.)

- **On the web.** A row above the feed, always there so Home does not jump: "New story", the
  viewer's own, then the people they follow in a ring that is strong while something is
  unopened. The row is a chunk of its own, and the viewer and the composer load when they are
  asked for. The viewer is a full-screen dialog on a dark stage: a tap on the right or the right
  arrow goes on, the left goes back, holding, Space or the button pauses, Escape, the cross or a
  swipe down closes. The bar of the story on show fills in six seconds and its end turns the
  page; with reduced motion nothing moves and nothing moves on. Under someone else's story is
  the answer (six emoji or a line), under one's own "Seen by n members" and, in the menu, "Take
  down"; a story that is not one's own can be reported from there. The composer previews the
  story as it will show, offers the six grounds as a radio group, and sends a picture through
  the cropper's new 9:16 frame. A profile picture wears the ring while its member has a story
  and opens it. In a chat the answer shows a small copy of the story above the words, and
  "This story is no longer available" once its time is up, which the bubble knows from the
  `expiresAt` it carries.

## Consequences
- Twenty-four hours is the promise, the job is the clean-up. Between the end of the day and
  the next run (five minutes at most) the picture is still in storage under an address only
  its viewers ever had; it is in no answer of the API.
- The `stories` table grows by one small row per story for good. That is the price of counting
  rather than tallying; an account's erasure takes its rows with it.
- A story's count of views includes members the author later blocked; the list leaves them
  out, like the lists of likes.
- "Must-see" can only be earned while the story shows. Twenty views arriving in the last
  minute still count, because each view runs the check.
- A reply needs a chat that may exist: a member who takes messages from nobody gets none to
  their stories, and the viewer is shown that instead of a box that fails.
- The viewer turns pages by itself, which is a moving thing the member did not start: it has
  a pause that holds, it stops while an answer is being written or a menu is open, and it does
  not start at all for whoever asked the system for less motion.
- Stories are not searched, tagged, mentioned in, reposted or quoted, and have no comments.
  Each of those would make them posts.
- No video and no sound. If that changes it needs a place to transcode and to store, which is
  a decision about the box before it is one about stories.
- Uploads gained a kind, so `UploadsService.discard` and the daily orphan job ask the stories
  table too (a file nothing names within a day of its upload goes, a story's picture stays as
  long as its row names it).

## Amendment 2026-12-09: how long a story's picture is cached
Every other upload is answered `public, max-age=31536000, immutable`: a key never gets new
content, so Cloudflare and the browsers may keep the file for good. A story's picture is the
one upload with an end. The frequent job deletes the file after the story's day, and a copy
at the edge would go on answering the address for anyone who kept it (the audit of
2026-11-19 named this for uploads in general; a story is where it shows).

**Decision.** Files under `story/` are answered `Cache-Control: private, max-age=3600`.
`private` keeps them out of every shared cache, Cloudflare included, so the address stops
answering when the file goes; a browser keeps its copy for an hour, which is enough for
turning back a page in the viewer and for the quote in a chat. The header is set in two
places that must agree: `apps/web/docker/Caddyfile` (production, where Caddy answers uploads
from the volume) and `cacheControlFor` in `apps/api/src/uploads/cache-control.ts` (the API's
own file route, for development and any setup without Caddy). A unit test reads the
Caddyfile and compares.

**Why not a short public time.** With `public, max-age=300` the edge would still answer for
five minutes after a story was taken down by its author or an admin, and Cloudflare's
"Browser Cache TTL" setting, when the zone has it set to a time, replaces a shorter `max-age`
from the origin. Cloudflare's documentation says in so many words that a response marked
`private` is not cached at the edge. It does not say whether that zone setting still touches
the header a browser gets for such a response, so RUNBOOK §2.4 has the one request that shows
it after a release.

**Consequences.** Each view of a story's picture reaches the box once per browser and hour
instead of being served by the edge. At this size that is nothing; if it ever matters, the
answer is a purge call on deletion, not a longer time. No story was ever cached at the edge:
this shipped in the same release as stories. A browser that already has the picture can show
it from its own cache for up to an hour after the story ended; the app itself stops showing
it at once. Pictures of posts and messages that are deleted stay cached as before (in
`BACKLOG.md`).

## Amendment 2026-12-09: a ring that shows, a row that keeps its order, and a new story that arrives
The owner's first days with stories on the live site showed four things the decision above
had not delivered. On a profile the ring was not there at all: it was a box-shadow on the
button, and the picture's own halo in the card's colour was painted over it. In the row the
ring of a member whose stories were all seen was drawn in the border colour, which on the card
is next to nothing, and the ring of an unseen one was the blue of every other control. A
member whose last story had just been watched stayed where they were until the row was read
again. And a new story from someone already watched showed up with the next visit to Home,
because "nothing is pushed" was the decision.

**Decision.**
- **The ring.** `.story-ring` in the stylesheet, one drawing for the row and the profile: a
  pseudo-element outside the picture (it takes no room, so nothing moved), masked down to its
  padding. While something is unopened it runs through three colours, the warm one into the
  brand's blue (`--story-ring-from` / `-via` / `-to`); once all was seen it is one grey
  (`--story-ring-seen`), 3:1 or more against the card in both themes, so a seen ring is still
  a ring. `data-seen` says which, and the button's name says it in words ("new" / "seen").
  On a profile the ring stands on a halo of the card's colour that keeps it off the cover,
  and it is the only ring there while the member has a story: the Collector's waits for the
  day, as it does in the row.
- **The order is one rule, applied on both sides.** `inRowOrder(groups, viewerId)` in
  `@beso/shared/stories`: the viewer's own, then whoever has something unopened, then the
  seen; among their kind, whoever shared last. The API answers the feed in it, and the row
  applies it again to the copy it holds, so the member whose last story was just watched is
  behind the unopened ones when the viewer closes, without a request. The viewer already
  takes its own order when it opens, so nothing moves under the reader. `showing` says `seen`
  of the stories that are left, so a member whose only unopened story ended in an open tab
  no longer reads as new.
- **Where a member's stories open** was right and is now written down: at the first one not
  opened yet, and at the first of all when everything was seen.
- **A new story is announced.** `StoryCreatedEvent` carries whose rows it belongs in: the
  author's own tabs, and the followers who may open it (`VisibilityService.viewersOf`: nobody
  on either side of a block, nobody who muted the author). The gateway sends them `story:new`
  with `{ userId }` and nothing of the story: what each of them sees of it is their own read.
  The web marks the row and that member's group stale (`ChatProvider`), which reads them
  again where they are on screen; after a gap in the connection it does the same, since
  nothing queues pushes. This replaces "nothing is pushed: the row is read when Home opens".
  Still nobody is notified of a story, and a story taken down or ended is still found out by
  the next read.

**Consequences.** Sharing a story now waits for the list of followers and the four queries of
`viewersOf` before it answers, as a post does for its activity. A row on screen changes its
order when a push arrives; the member with the new story comes to the front, which is the
point. The first paint grew by the handler and the event's schema, 247.0 to 247.1 kB (budget
248). Covered by `packages/shared/src/stories.test.ts` (the order), `stories.test.tsx` (the
row after watching, the ring's state, the push, where a member opens),
`test/stories.int-spec.ts` (who is told, the order after a new story) and
`e2e/stories.spec.ts` (two browsers: watched, moved back, a second story arrives without a
reload and opens first).
