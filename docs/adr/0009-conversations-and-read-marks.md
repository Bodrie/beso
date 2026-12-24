# 0009 – Conversations as records, read state per member

Date: 2026-10-16 · Status: Accepted · Plan: §4.8 (8e)

## Context

Until v2.1 a message had a sender and a recipient, "conversations" were derived on the fly (`DISTINCT ON` the other party) and read state was a `read_at` stamp on every message. That shape cannot express a group: there is no recipient, no title, no member list, and "read" has to be answered per person.

## Decision

- `conversations` is a table with a `kind` (`direct` | `group`), an optional `title`, a creator and a denormalised `last_message_at`. A direct conversation is unique per pair through `direct_key` (`<smaller user id>:<larger user id>`) and is created the first time either side opens the thread (`PUT /conversations/direct/:userId`); it is listed only once it has a message. A group is created on purpose (`POST /conversations`) and is listed right away.
- `conversation_members` holds who is in a conversation and their read mark: `last_read_at`. Everything created up to that moment counts as read. Writing a message moves the author's own mark. Unread counts are computed from it (`messages from others with created_at > last_read_at`), and so are read receipts ("Seen" when the other member's mark passed my last message; "Seen by Bob", "Seen by everyone" in a group). Messages carry no read state of their own.
- Messages belong to a conversation (`conversation_id`), not to a recipient. Every list, send, read and member change goes through a membership check, and non-members get a 404 so the existence of a group never leaks.
- Membership changes stay small: any member can add people, anyone can leave, the last one out deletes the group. No admin roles, no renaming, no removing others. Those are backlog items if they are ever wanted.
- Realtime fan-out uses the existing per-user rooms: domain events carry the member ids, and the gateway emits to each `user:<id>` room (never to an empty room list, which socket.io treats as "everyone"). Membership changes push a `conversation:update` reference and the client refetches the conversation; a member who left gets `conversation:removed`. Typing relays look the membership up per signal; relays are chained per socket so a "stopped" can never overtake a "started".
- The migration `20261016101500_group_conversations` carries existing direct messages over: one conversation per pair, both people as members, each member's mark set to the newest message they had read or written.

## Amendment 2026-10-19: chat bubbles (plan B3a)

Messages that arrive while the viewer is elsewhere in the app surface as **chat bubbles**:
round avatars docked at the right edge (a row under the header on phones), one per
conversation, four at most, newest nearest the corner, each carrying the conversation's unread
count. A bubble opens a **chat window**, a docked mini thread (two side by side on a desktop,
one full-width panel on a phone) that reuses the messages page's `Thread` and composer and
therefore its cache and read marks: opening a window reads the thread, a message into an open
window is read on arrival, and a bubble on its own never reads anything. Minimising keeps the
bubble; the X hides a conversation until its next message; visiting the messages page clears
the layer (the page owns the threads); the viewer's own messages never raise a bubble. State is
per tab and in memory. The preference `chatBubbles` (default on) lives in `users.settings`, a
JSON column validated by the shared `userSettingsSchema` and changed through
`PATCH /users/me/settings`; two more keys (`messageSound`, `browserNotifications`) are reserved
for the chat follow-ups. Reads are now pushed to **every** member, the reader included, so the
reader's other tabs lower their badge (review L9).

## Amendment 2026-10-19: chat follow-ups (plan B3b)

- **Deleting a message.** The sender can take a message back at any age. It is a soft delete:
  `messages.deleted_at` is set, the text is cleared and the picture is discarded, but the row
  keeps its place so ordering, keyset cursors and read marks hold. Everyone sees "Message
  deleted" (the list snippet too, when it was the newest message); deleted messages count for
  nobody as unread. `DELETE /conversations/:id/messages/:messageId` answers the message as it is
  now, and `message:deleted` pushes the same to every member.
- **Group roles.** `conversation_members.role` (`admin` | `member`). The creator starts as admin
  (the migration backfills existing groups from `created_by_id`, falling back to the
  longest-standing member). Admins rename the group (`PATCH /conversations/:id`), remove people
  (`DELETE /conversations/:id/members/:userId`) and hand the role on or take it back
  (`PUT /conversations/:id/members/:userId/role`); demoting the last admin is refused. Anyone
  still adds people and leaves. When the last admin leaves, is removed or deletes their account,
  the longest-standing member is promoted (`promoteIfNoAdminSql`, run inside the same
  transaction). This supersedes the "no admin roles, no renaming, no removing others" line above.
- **System lines.** Membership changes and renames are written into the thread by the server as
  messages of `kind = system` with a small JSON subject (`system_meta`, the shared
  `systemLineSchema`: type, actor, people concerned, new title, with names as at the time so a
  line still reads after someone left). They are pushed like any message (`message:new`), move
  the conversation up the list and become its snippet, but count for nobody as unread, move no
  read mark, raise no chat bubble and no alert, and cannot be deleted.
- **List pagination.** `GET /conversations` is keyset-paginated on the activity stamp
  (`COALESCE(last_message_at, created_at)`, so a new group without messages sorts by its
  creation) and the id; the page's ids come from SQL and are hydrated afterwards. The web list
  is an infinite query and loads more on scroll.
- **Reading UX.** A "n new messages" pill when a push arrives while the reader is scrolled up;
  the unread total in the tab title (`(3) Messages · BeSo`, one owner for the title and one
  for the badge in `lib/document-title.ts`); a sound (Web Audio, no asset) and a browser
  `Notification` for messages that arrive while the tab is hidden, each behind its account
  preference (`messageSound`, `browserNotifications`). The permission is requested only from the
  Settings switch.

## Amendment 2026-10-20: chat extras (plan C5)

- **Editing a message.** The sender changes the text of a message that is neither deleted nor a
  system line (`PATCH /conversations/:id/messages/:messageId { content }`); the picture stays.
  The previous text is kept in `message_revisions` and `messages.edited_at` is stamped, on the
  pattern of posts and comments (`GET …/messages/:messageId/revisions`, members only); an
  unchanged text is a no-op. Everyone, the sender's other tabs included, gets the new copy as
  `message:updated` and replaces the old one in place: nothing moves, no read mark changes, no
  bubble or alert is raised, the list snippet follows. The web offers "Edit message" in the
  sender's message menu and edits in the bubble with the shared `InlineEditor`; "edited" opens
  the history (`EditedMarker`). Chat windows get it with the same `Thread`.
- **Reactions on messages.** `message_reactions(message_id, user_id, type, created_at)`, one
  per member and message, switching updates it (`PUT`/`DELETE …/messages/:messageId/reaction`,
  answering the message). Deleted messages and system lines take none. The message carries the
  **plain list** `reactions: [{ userId, type }]` rather than the per-viewer summary the plan
  named: a push is the same for every member, so each client derives counts and its own
  reaction from the list (`reactionSummaryOf`); threads are never ranked by reactions, so no
  counter is kept. The change travels as the same `message:updated`. On the web the picker sits
  in the bubble's hover toolbar (always visible on phones) and the pills below the bubble reuse
  the comments' `ReactionBar`; a reaction is optimistic, counts for nobody as unread and plays
  no sound.
- **Two more system lines.** `group_created` ("Alice created the group", written inside the
  creation transaction, so a new group's thread is never empty) and `admin_added` /
  `admin_removed` ("Alice made Bob an admin", "Bob removed Alice as admin", written with the
  role change and pushed like a rename's line).
- **The sound rule.** The message sound (`messageSound`) plays for every message from someone
  else that is not on screen in the receiving tab — hidden tab, or a visible tab where that
  conversation is neither the open thread nor an open chat window — which is exactly when a
  bubble appears or the Messages badge goes up. The browser `Notification` stays hidden-tab
  only: a visible tab shows the bubble instead. `subscribeToMessages` listeners now receive
  `{ onScreen }` with the message so the alerts and the bubbles agree.

## Amendment 2026-10-23: posts sent to chats, the newest chat opens by itself (owner's request, R5)

- **A message can carry a post.** "Send post" on every post card picks up to ten chats or people
  (recent chats first, a search over chats and members otherwise; someone with a direct chat is
  offered once, as that chat), takes an optional message and sends it to each as a message of its
  own: `sendMessageSchema.postId` on the same HTTP route and socket event, a person without a
  chat gets one through `ensureDirect` first, and what failed stays chosen for another try.
  Migration `shared_posts`: `messages.shared_post_id` (foreign key, `SET NULL` when the post is
  deleted) and `messages.shares_post`, which stays true so the bubble keeps a frame, the way
  `posts.was_quote` does for quotes (ADR 0017). The sender must be able to see the post (unknown
  → field error `postId`, a block between sender and author → 403 `BLOCKED`, as for a quote).
- **The message names the post, the members load it.** `message.sharedPost` is `{ id }`,
  `{ unavailable: true }` or null, not an embed: one push serves every member (amendment 3's
  reason for the plain reactions list), but who may see a post differs between them. Each client
  reads it through `GET /posts/:id` into the post page's cache (`postQueryOptions`), so the
  viewer's blocks apply, a 404 shows the same "This post is unavailable" frame as a deletion, and
  a like given on the post page shows in the chat too. The cost is one request per distinct post
  in a loaded thread, cached. Deleting the message clears the reference with the text and picture.
  The list snippet, the alert and the push say "Post" / "Sent a post" when there is no text; the
  export lists `sharedPostId`. Sending a post notifies nobody beyond the message itself.
- **Two panes open the newest chat.** On widths from `md` up, `/messages` redirects to the chat at
  the top of the list (newest activity), as Messenger's web app does, and reads it as a click
  would; only a member without a single conversation sees the empty pane with "New message" and
  "New group". On phones the list stays the page.

## Amendment 2026-10-23: replies (owner's request, R6)

- **A message can answer another one** of the same conversation: `sendMessageSchema.replyToId`
  (a member's message that is still there; another conversation's, a system line or a deleted
  one is a field error), stored as `messages.reply_to_id` (`SET NULL`) with `is_reply`, which
  stays true so a reply whose original left with its sender's account shows "Original message
  unavailable", the same pattern as `shares_post`.
- **The quote is the original as it is now.** `message.replyTo` carries the original's id,
  sender, the start of its text (`REPLY_EXCERPT_LENGTH`), what it carried besides text and
  whether it was deleted, read from the original at every read, so a thread loaded after an
  edit or a deletion quotes that; a client that has the original loaded prefers it, so an edit
  or a deletion pushed later shows in the quotes at once without the replies being pushed again.
  Unlike a shared post (amendment 2026-10-23 above), the same quote serves every member: they all
  see every message of the conversation. Deleting a reply clears its reference.
- **On the web** "Reply" sits in the bubble's hover toolbar and first in the press-and-hold
  actions; the composer shows "Replying to …" above the field (its description), cancelled with
  the button or Escape; the quote above the reply is a button that scrolls to the original and
  rings it, or says it is further up when that part of the history is not loaded.

## Amendment 2026-10-31: group pictures (owner's request, R11)

- **A group can have a picture.** `conversations.picture_key` (migration `group_pictures`) names
  an upload of the new kind `group`, framed like an avatar (1:1, 512², the `PROFILE_PICTURE_SIZES`
  entry the web cropper and the API preset share); the upload must be the caller's, as for a
  profile picture. Admins set it with `PUT /conversations/:id/picture { pictureKey }` and take it
  away with `DELETE /conversations/:id/picture`; both answer the conversation, write a system
  line (`picture_changed`, `picture_removed`) and push `conversation:update` the way a rename
  does; the same key again, or removing from a group without one, is a no-op.
  `conversation.pictureUrl` carries it and is null on direct threads.
- **Files follow the references.** The replaced or removed file is discarded at once; the last
  member leaving discards the picture with the group; `UploadsService.discard` and the orphan job
  count the column among the references; account erasure discards the pictures of the groups it
  deletes. The foreign key is `SET NULL`, so a picture leaves with the account of the member who
  uploaded it (ADR 0012 erases every file of a member) and the group shows the plain tile again.
- **On the web** `ConversationAvatar` shows the picture wherever a group is drawn (the list, the
  thread header, chat bubbles and windows, "Send post"). The members dialog offers admins a
  "Group picture" field, the shared `ImageField` and cropper, but every change is its own request
  (no Save button) and the thread reads "Alice changed the group picture". A picture at group
  creation is not offered yet (`BACKLOG.md`).

## Amendment 2026-10-31: voice messages (owner's request, R12)

- **A message can be a voice clip**, alone: no text, picture or post with it, though it may
  answer another message. The browser encodes it: the microphone goes through Web Audio into
  libopus compiled to WebAssembly (`opus-recorder`, loaded on the first press of the
  microphone), mono Opus at 32 kbps in an Ogg container, and an analyser beside it measures the
  loudness that becomes the live meter and the waveform. Half a minute at most; the recorder
  stops itself there. The API never decodes or re-encodes audio: `POST /uploads/voice` (kind
  `voice`, keys `voice/<uuid>.ogg`, `VoiceProcessor`) checks the magic bytes and the Opus
  identification header, caps the size at a megabyte and reads the length from the last page's
  granule position, refusing anything over the limit; the row keeps `uploads.duration_ms`.
- **Shape.** `sendMessageSchema.voiceKey` (an own upload of the voice kind, exclusive with
  text, `imageKey` and `postId`) and `voicePeaks` (up to 64 values between 0 and 1); migration
  `voice_messages` adds `messages.voice_key` (SET NULL, like the picture) and `voice_peaks`.
  The message answers `voice: { url, durationMs, peaks } | null`; the reply quote, the list
  snippet, the push and the announcement say "Voice message"; the export carries `voiceUrl`.
  A voice message cannot be edited; deleting it discards the file as a picture's is.
- **Playing.** One clip plays at a time across the app (`voicePlayer`, one audio element):
  starting another stops the current one, and a thread leaving the screen stops its clip. The
  bubble (`VoiceNote`) shows play or pause, the waveform filling as it plays (a slider for the
  keyboard and assistive technology: the arrows seek a second, with Shift five) and the time
  left. Where the browser cannot play Ogg Opus the bubble offers the file to download instead;
  Safari is expected to be that browser until it is checked on a real iPhone, after which the
  fallback is `opus-recorder`'s decoder through Web Audio (`BACKLOG.md`).
- **Composer.** A microphone button (shown only where recording is possible, disabled while a
  picture is attached) turns the row into a recording bar with cancel, timer, meter and stop;
  the finished clip uploads at once and shows as a preview to listen to, discard or send, the
  way a picture does. Phones need the audio context created inside the tap, so the recorder
  creates it before anything awaits.

## Amendment 2026-11-18: several pictures in a message (owner's request, R14)

- **A message carries up to ten pictures.** `message_images` (migration `message_images`:
  `message_id`, `position`, `key`; the chat's twin of `post_images`) replaces
  `messages.image_key`, and the one picture of every older message became its first row.
  `sendMessageSchema.imageKeys` takes the sender's own uploads of kind `message`, each once, at
  most `MESSAGE_MAX_IMAGES` (10), in the order they are shown; pictures still never go with a
  voice message. The message answers `images: StoredImage[]`. Ten rather than a post's four: a
  chat is where an evening's photos go, and the upload route allows twenty a minute.
- **Tabs opened before the deploy** keep working for a release, the way D2 did it for posts:
  the single `imageKey` is still accepted (`messageImageKeysOf` folds the two fields, the list
  wins) and `image` / `imageUrl` still answer the first picture, so such a tab shows one of
  several. New code reads and sends neither (`BACKLOG.md` has the removal).
- **Files follow the rows.** Both foreign keys cascade: the pictures are the sender's own
  uploads, so the rows leave with the account whichever cascade runs first. Deleting the
  message deletes its rows and discards every file; `UploadsService.discard` and the orphan job
  count `message_images` among the references; the export lists `imageUrls` per message. A
  reply's quote still says `picture` whatever the number; the list snippet, the announcement,
  the tab's alert and the push count them ("3 pictures", "Sent 3 pictures").
- **Composer.** The file dialog takes several files at once, and more can be added until the
  limit. One picture previews as before; several show as a strip of thumbnails in the order
  they go out, each with its own progress, retry and remove. The message waits for every upload
  (one that failed holds it back until it is retried or removed) and the optimistic bubble
  shows the local previews (`useImageUploads(...).handOver()`), which the thread revokes once
  the message is confirmed.
- **Thread.** One picture keeps its own proportions. Several lie as a **pile**
  (`MessagePictures`): the first on top, the next two leaning out behind it, their number on a
  tag; a press opens the viewer on the first, and the viewer pages through the pile and on
  through the other pictures of the loaded thread (it keeps the message's id and the place in
  it). "Download pictures", beside the bubble and under a press-and-hold, saves the whole pile
  one file after another. A grid like a post's was the alternative; the pile keeps the bubble
  the size of one picture however many it carries and says "there is more" at a glance, which
  suits the narrow chat windows.

## Amendment 2026-12-04: muting a chat, searching the chats (R22)

- **Mute** is a member's own setting on their membership (`conversation_members.muted`), not a
  property of the conversation: the answer a member reads carries `muted` for them alone (a
  field of the conversation next to `unreadCount`, never of a member row), nobody else is
  told, and `PUT`/`DELETE /conversations/:id/mute` answer the conversation. On or off, without
  a duration: "for eight hours" needs a clock nobody asked for yet, and the column can become a
  timestamp later without changing the routes.
- **What it silences.** The server sends no web push about that chat to that member
  (`PushService.message`). In the app the message still arrives and the thread and the list
  show it, but the chat provider tells no listener (so no sound, system notification or
  bubble), and the unread total behind the navigation badge and the tab title leaves the chat
  out. The chat's own row keeps its count, in a quieter badge, with a "muted" mark. System
  lines and read marks are untouched.
- **Search** is `GET /conversations?q=`: the caller's chats whose title, or one of whose other
  members' name or username, contains the words, newest activity first, paged like the list.
  It is asked of the server because the list is paged; `LIKE` over one member's chats needs no
  index. The web keeps the answer in a list of its own, read when asked: the live list is the
  one the pushes maintain.

## Amendment 2026-12-04: who may write, online status and "Seen" (R23)

Three account preferences (`users.settings`, Settings → Privacy), all the member's own:

- **`messagesFrom`**: `everyone` (default), `following` (the people the member follows) or
  `nobody`. It decides who may *start* a chat with the member or add them to a group, not who
  may talk in one: `VisibilityService.closedTo(sender, recipients)` is asked when a direct chat
  is created, at the first message of a direct chat that has none yet (a thread opened before
  the door closed is no way round it), and for everyone named in `createGroup` and
  `addMembers` (not for those already in the group). A chat under way goes on, and the member
  can always write first, after which the other side answers. The refusal is a 403 for a
  direct chat and a field error naming the person for a group; neither says whether it was a
  setting or a block. The same rule also keeps both sides of a block out of each other's
  groups, which until now only checked that a member exists. `UserPublic.canMessage` is the
  rule as it applies to the viewer, read from the columns every profile row already selects.
- **`showOnline`**: off, the member's sockets are not in the presence list and are not in the
  room that gets it (they are handed an empty list). Everything else about the socket is as
  for anyone. A change of the preference is applied to the open sockets at once
  (`UserSettingsChangedEvent`), without a reconnect. The list stays global otherwise: it still
  ignores blocks.
- **`showSeen`**: off, the member's read mark is shown to nobody else, and nobody else's is
  shown to them: `toConversation` blanks `lastReadAt` of the others for a viewer unless both
  show it, and `conversation:read` goes only to `seenAudience` (the reader's own tabs always,
  so their badge goes down). The member's own mark and unread counts work as before.

Both of the last two are mutual on purpose: hiding one's own while reading everyone else's is
the asymmetry that makes such a switch feel unfair in a small community.

## Amendment 2026-12-04: a pinned message, search inside a chat (R24)

- **One pin per chat.** `conversations.pinned_message_id` (SET NULL) names the message kept in
  view above the thread; the conversation answers `pinnedMessageId`, nothing more, and the
  thread shows the message from its own loaded copy or fetches it alone
  (`GET /conversations/:id/messages/:messageId`). Either side of a direct chat pins and unpins;
  in a group the admins do. `PUT /conversations/:id/messages/:messageId/pin` and
  `DELETE /conversations/:id/pin` answer the conversation and write a system line (`pinned`,
  `unpinned`); a member's message that is still there, another pin replaces it, the same pin
  again is a no-op. A message taken back loses its pin without a line. Several pins and a list
  of them were the alternative: one is what a small chat needs (the address, the date), and
  the column can become a table without changing what a thread reads.
- **Search** is `GET /conversations/:id/messages/search?q=`: members' messages that are still
  there and whose text contains the words (escaped `ILIKE`, from two letters), newest first,
  paged. No index: it runs inside one conversation's messages, which the thread's own index
  already narrows down.
- **Going to a message that is not loaded.** A thread is one list from the newest message
  back, and a jump must not tear a hole into it. `GET /conversations/:id/messages?through=<id>`
  answers everything from the cursor back to that message, itself included, in one response
  (at most `MESSAGES_THROUGH_MAX`, refused beyond that rather than cut short), with that
  message as the next cursor; the web appends it as one more page. The pin, a search result
  and a reply's quote all go through it, so "that message is further up: scroll to load it" is
  gone. A window around the message (the other design) would have needed a second kind of
  cache for a thread and a way to stitch the two together.

## Amendment 2026-12-22: notes to oneself (owner's request, R29)

A member can write to themselves: a place for notes, links and pictures, and for posts sent
there from the feed. The request named the trap as well: no message twice, and nothing that
comes back as received.

- **A direct conversation with one member.** `PUT /conversations/direct/:userId` with the
  caller's own id no longer answers 400: it finds or creates the conversation whose
  `direct_key` is their id twice and whose only member is them. No new kind, column or
  migration. A message there is one row with one sender, so there is no second copy to show;
  the unread count never counted one's own messages, so it stays 0; `message:new` goes to the
  member's room once and reaches their tabs as any message of theirs does; web push, the sound,
  the alert and the bubbles only ever concerned other people's messages.
- **Nobody else is asked.** No block and no "who may message me" applies: the member who takes
  messages from nobody still writes to themselves. Only they read it (404 for anyone else, as
  for every conversation). Like any direct thread it is listed once something was said, and the
  list's search finds it by the member's own name. Its messages count for the message badges
  like any others; account deletion erases it with the other direct threads.
- The alternatives were the member in the conversation twice, or a flag on a group of one: both
  need every reader of `members` to know about them. One member in a direct conversation needs
  the web to know one thing.
- **Web.** That one thing is `isOwnNotes(conversation, me)`: a direct conversation in which
  every member is the viewer. There `directPeer` answers the viewer and `conversationName`
  their name with "(you)", the second line reads "Notes to yourself", and there is no presence
  dot, no "Seen", no "You:" in the list row and no mute button. The way in is the first row of
  the New message dialog (and `/messages/with/<own username>`); "Send" on a post offers the
  viewer by name.

## Consequences

- The web client addresses threads by conversation id (`/messages/:conversationId`); `/messages/with/:username` resolves a person to their direct thread and redirects. Member lists, per-member read receipts and multi-person typing all derive from the conversation's `members`; a group's avatar is its own picture when an admin set one (amendment 2026-10-31), a tile otherwise.
- The conversations list is still capped at 100 and not paginated (unchanged from v2.0); pagination by `last_message_at` is possible later without a schema change.
- Presence and typing remain in-memory per API instance (ADR 0002's single-instance assumption still holds).
