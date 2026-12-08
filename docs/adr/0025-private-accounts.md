# 0025 – Private accounts: a flag on the account, a request before the follow, one rule for who reads a post

Date: 2026-12-08 · Status: Accepted · Plan: `IMPLEMENTATION_PLAN.md` §7a (C4)

## Context
Every member could read every post. ADR 0016 added who may *not* see whom (blocks, mutes,
suspensions) and put that question in one place, `VisibilityService`; private accounts were
parked then with the note that they need the same layer, a request state on follows, and rules
for the followers an account already has. Some members want to choose their readers, and
stories (F8) are planned to be read by the same rule, so it had to exist first.

"Private" is a word members bring from elsewhere, and it means a specific bargain there: the
account can still be found and asked, its posts are for the followers it accepted, and nobody
passes them on. The decisions below are about holding that bargain in every corner of an app
that was built on "a post is for everyone":

- **Lists.** A post reaches people through the feed, a profile, Explore, a tag's page, search,
  bookmarks, the list of quotes, and as the embed of a quote.
- **Other people's doings.** "Bob liked Carol's post" goes to Bob's followers with the post's
  words in it. A mention sends a notification that links to the post. A quote carries the
  original inside it. A post can be sent into a chat.
- **The past.** An account that turns private already has followers, and posts that others
  reposted, quoted, bookmarked and commented on.
- **Counts.** Trending tags count posts.

## Decision
- **A flag on the account.** `users.is_private`, a column and not a key of `users.settings`:
  every list asks about it in SQL. `PUT` and `DELETE /users/me/private` switch it and answer
  "me". Turning it on changes nothing for the followers there are; they stay, and the member
  removes whom they do not want (R20's "Remove this follower"). Turning it off lets in everyone
  who was waiting, in the same transaction, because nothing is left to ask about.
- **What it closes, and what it leaves.** Closed to everyone but the member and their
  followers: the posts and everything under a post (comments, revisions, who liked and reposted
  it, its poll), the member's badges, and the lists of who follows them and whom they follow.
  Left open: the header (name, pictures, bio, city, site, the three counts, the avatar's ring),
  being found (people search, suggestions, any list of people they are in) and "Followed by Bob,
  who you follow", which is what tells a stranger whether to ask. What a private member does
  under someone else's open post (a comment, a like, a repost) is seen where that post is seen.
- **A request before the follow.** `follow_requests(requester_id, target_id, created_at)`, one
  row while the member has not answered. The follow routes keep their shape and gain the other
  half:

  | | |
  |---|---|
  | `PUT /users/:id/follow` | follows, or asks when the account is private; answers `{ following, requested }` (200; it was a 204) |
  | `DELETE /users/:id/follow` | unfollows, or takes the request back |
  | `PUT /users/:id/follower` | the yes to that member's request (404 without one) |
  | `DELETE /users/:id/follower` | removes a follower (R20), or says no to their request |
  | `GET /users/me/follow-requests`, `…/count` | who is waiting, newest first; how many |

  A no is silent and the member may ask again. The follow an invite makes (F1) is not asked
  about: the inviter asked for it. A block takes waiting requests with it, both ways, as it
  takes follows. A suspended member's request waits unseen.
- **One rule for who reads.** `VisibilityService.closedIds(viewer)` is every private account
  the viewer neither owns nor follows. It joins the lists the services already put into their
  queries, so each kind of query asks one question:

  | Asked by | List | Made of |
  |---|---|---|
  | lists of people, comment authors | `blockedIds` | blocks, suspensions |
  | whom a notification or an activity is from, suggestions | `silencedIds` | + mutes |
  | every list of posts, and quote embeds | `hiddenAuthorIds` | + mutes + closed |
  | a profile's posts | `unreadableAuthorIds` | blocks, suspensions + closed |
  | one post, and anything under it | `canRead(viewer, author)` | the same, in one query |

  A post the viewer may not read is a 404 wherever it is asked for by id (`PostsService
  .assertReadable`, used by the post, its comments, revisions and people lists, bookmarks; the
  comment routes ask it of the comment's post). Doing something to it (`assertMayReach`: a
  like, a comment, a vote, a reaction) is the 403 `BLOCKED` it was across a block, and a 404
  where the account is closed. Undoing one's own (unlike, unrepost, removing a bookmark) is
  never refused.
- **Nobody carries a private post further.** A repost or a quote of a private account's post is
  refused for everyone else (403), followers included; the author may quote themselves. A post
  says so (`followersOnly`), the card shows a lock and no repost control. Sending the post into
  a chat stays possible: the message holds only the id and every member loads the post
  themselves (ADR 0009 amendment 4), so whoever may not read it gets the empty frame.
- **The past is read through the rule, not rewritten.** Reposts, quotes, bookmarks, likes and
  comments from the time the account was open stay as rows, and counts keep counting them. A
  repost of a closed author's post is left out of the unions, a quote shows "unavailable"
  where the original was, a bookmark leaves its owner's list, and the member who liked or
  commented no longer opens the post. Opening the account brings all of it back.
- **What would leak through others.** Activities ask the rule about the post's author, both
  when the list is read and when a new one is pushed (`viewersOf(viewers, subjects,
  postAuthorId)`: a private author narrows the audience to their followers). `notify` writes
  nothing about a post its recipient cannot open, which covers a private account mentioning a
  stranger, a private account quoting someone it is closed to, and a poll's end for a voter who
  was since removed. Trending tags and the `#` suggestions count the posts of open accounts
  only.
- **Telling people.** `FOLLOW_REQUESTED` goes to the member and is there exactly as long as
  the request waits: a no, a withdrawal or a block removes it, and a yes turns the same row
  into `USER_FOLLOWED` where it stood, already read, since it was the member's own doing.
  `FOLLOW_ACCEPTED` goes to the one who asked, also when the account simply opened, and goes
  again with the follow. Both belong to the kind `follows` (R25). Because that kind can be
  switched off and rows age out after ninety days, the requests are never reachable through
  notifications alone: the notifications page and Settings both lead to `/follow-requests` with
  the number waiting.
- **On the web.** The follow button has a third state, "Requested", and a press on it takes
  the request back; the server's answer replaces the optimistic guess, so a button drawn before
  the account changed still ends up right. A closed profile shows its header with a lock by the
  name and one notice under it instead of the tabs. `/follow-requests` lists who is waiting
  with Accept and Decline (someone accepted stays for that visit with "Follow back"); the same
  two buttons sit on the notification. The switch is the first control of Settings → Privacy. A
  pushed `FOLLOW_ACCEPTED` refreshes people and posts, so a profile that was closed opens in
  the tab that was looking at it.

## Consequences
- The rule is a list of ids fetched per request, like the lists of ADR 0016: every private
  account the viewer does not follow. That is one indexed query and fine for a network of this
  size; the way out when it is not is the same condition inside each query (`NOT is_private OR
  author = viewer OR EXISTS follow`), which `canRead` already is for one author.
- A private member's comments, likes and reposts on open posts are public, as on Instagram
  and unlike Twitter, where protected replies are hidden everywhere. The simple statement
  "what is under an open post is open" was worth more than the second rule.
- Going private does not unmake what was seen: a non-follower who was notified about a post
  keeps a notification that now leads to "not found", and counts on the member's posts still
  include people who no longer read them.
- Followers from before are not asked about. An account that wants a clean start removes them
  one by one; there is no "remove everyone".
- Unfollowing a private account closes it at once and is not confirmed first; getting back in
  takes a new request.
- `PUT /users/:id/follow` answers 200 with a body where it answered 204. The web's client
  ignores a body it did not ask for, so tabs open across the deploy keep working.
- Admins still act on reported posts of private accounts: the reports queue reads by id and
  is not a member's view.
- The first paint grew by about 0.6 kB (two flags on every profile, one on every post, the
  follow button's third state): the budget went from 262 to 263 kB, recorded in
  `scripts/bundle-budget.mjs`.
- Stories (F8) read through `canRead`. A new list of posts takes `hiddenAuthorIds`, a new
  thing under a post takes `assertReadable`, and a new notification about a post is covered by
  `notify` already.
- Not built: audiences per post, "close friends", hiding the counts or the header, approving
  followers of an open account, and a bulk answer to requests.
