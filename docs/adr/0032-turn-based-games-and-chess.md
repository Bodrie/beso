# 0032 – Turn-based games: one engine for two players, with chess as its first game

Date: 2026-12-11 · Status: Accepted · Plan: `IMPLEMENTATION_PLAN.md` §7 (F5, F6), defaults P5

## Context
Track F put "games that others can watch" third: something members do together that fits what
the platform already has (a socket, notifications, profiles, an activity feed). The plan was an
engine proved on Connect Four (F5) and then chess (F6). The owner asked for chess first, so the
engine comes with it and Connect Four waits as a small slice on top.

What shapes it is what shaped the rest of Track F: one home box, few members online at the
same moment, no timers that a restart would lose, and a first paint that has a kilobyte to
spare.

## Decision
- **A game is two members, a position and a record.** `games` holds the game as it stands
  (the position in the game's own notation, a FEN for chess; whose move; by when), `game_moves`
  the record, one row per move in the game's notation (SAN), keyed `(game_id, ply)`.
  The two players are columns (`first_player_id` moves first, white in chess), both
  `ON DELETE CASCADE`: a game goes with either account, as a direct chat does, so the erasure
  (ADR 0012) needs nothing of its own. Statuses: `invited`, `active`, `finished` (a winner, or
  none for a draw, and an `end_reason`), `declined`, and `cancelled` for what never counted.
- **The rules are a contract, shared with the browser.** `GameRules` in `@beso/shared/games`:
  `start()`, `turn(position)`, `play(record, move, seat)` and `outOfTime(position, seat)`, pure
  functions over plain data. The API referees with them (`RULES` in `games/games.rules.ts`), the
  browser judges a move with the same code before sending it. A move is always judged on the
  whole record, because some rules are about the game and not the position (the same position
  three times). A new game is one implementation of the contract and one line in `RULES`.
- **Chess is chess.js behind that contract** (`@beso/shared/chess`, BSD-2): FEN, SAN, mate,
  stalemate, repetition, the fifty-move rule, insufficient material. A move comes in as SAN or
  as its squares (`e2e4`, `e7e8q`) and is kept as SAN (never `--`, chess.js's null move:
  amended by ADR 0033). Out of time is a loss unless the other side has nothing to mate
  with. Two entries, because a list of games needs no rules:
  `@beso/shared/games` (what a game is) and `@beso/shared/chess` (the rules and the library),
  neither re-exported from the main entry.
- **Every change is one guarded `UPDATE`.** A move carries the `ply` its sender saw; the
  service checks it and the statement repeats the check (`WHERE status = 'active' AND
  move_count = $ply`), so a double press or two tabs give one move and a 409. The same for an
  answer to an invitation, a resignation, a draw and the clock.
- **No timer runs for a clock.** By correspondence a player has 1, 3 or 7 days for each move.
  Live, each has a clock (5+0, 10+5, 15+10): the row keeps what each seat had left at the last
  move and when that was, and `deadline_at` is when the player to move is out of time. It is
  checked when a move arrives (a late move is not played: the game is lost on the clock), when
  a player claims it (`POST /games/:id/claim-timeout`; the browser counts down and asks at
  zero) and by the frequent job for games nobody is looking at. A live clock starts with its
  player's first move, and each has five minutes to make it. The game's clocks travel with the
  server's own time (`asOf`), so a countdown does not depend on the browser's clock.
- **A game that had not begun does not count.** Given up or timed out before both have moved,
  it is `cancelled`: no result, no notification, nothing in anyone's record.
- **Invitations.** `POST /games` is an invitation the other member answers; `gameInvites`
  (everyone, the people I follow, nobody) is theirs to set, a block refuses it, one invitation
  waits between two members at a time, twenty per member. Unanswered, it is taken back after a
  week (a quarter of an hour for a live game, which is for now or not at all). A rematch is an
  invitation with the seats swapped, one per game; the other player asking is the yes.
- **Who may watch is set per game**: everyone, the followers of either player (the default,
  P5), or the two players alone. `GamesService.maySee` is the one rule, for the read, the
  list of games to watch and the socket's room; a block with either player closes it.
- **Realtime tells which game changed, never what.** Every change emits `GameChangedEvent`;
  the gateway sends `game:update { gameId }` to the players' rooms and to the game's room,
  and whoever shows the game reads it again as they may see it. A socket joins a game's room
  with `game:watch` after the same check as the read. The room's members who are not playing
  are the watchers: a count on the page, no names (P5), kept in memory like presence.
  `game:watch`, `game:unwatch`, `game:update` and `game:watchers` are named in
  `@beso/shared/games`; the first paint carries none of it, the lazy screens listen through
  the provider's socket (`useChat().getSocket()`).
- **Who is told.** Notifications `GAME_INVITED` (there while the invitation waits),
  `GAME_ACCEPTED`, `GAME_TURN` (one row per game, new again with each move, not written for a
  player who has the board open) and `GAME_ENDED` (to each player from the other, except the one
  whose doing it was); a kind of their own (`games`) with its switch, and `pushGames`. A
  finished game that others may watch is an activity (`GAME_WON`, `GAME_DRAWN`). A block makes
  the member who blocks resign the games against the other and ends their invitations.
- **The board is ours.** Sixty-four buttons in reading order, each named by its square and
  what stands on it ("e2, white pawn"), walked with the arrow keys, played with Enter or by
  pressing two squares, and a piece can be carried with a mouse, a finger or a pen. A move can
  also be typed in notation; the record is a table that can be walked back through; what
  happened is announced. react-chessboard (MIT) is used for the drawings of its pieces only:
  its own board makes every piece a focusable button without a name, which fails the audit and
  strands the keyboard.

**Not built now.** Connect Four and the later games; the badges of F5 and F6; ratings and
leaderboards; a game invitation from a chat's header; engine assistance cannot be prevented
in casual play and is not policed.

## Consequences
- Three tables, two columns (`notifications.game_id`, `activities.game_id`) and six enum
  values in one migration. The export lists a member's games with their records.
- A live game needs both players there; the grace for a first move and the short life of a
  live invitation are what keeps an absent player from costing the other one a result.
- The clock is as good as the claim: a player who leaves a lost position on the clock loses
  when the other claims it, or within five minutes by the job.
- Chess and its board are 24.6 kB gz in a chunk of their own, loaded with the page of a game.
  The first paint gained the game notification types, two settings and the navigation entry,
  and the arrival of these screens made the bundler cut Radix's dialog out of the entry chunk
  (24 initial files, 249.7 kB against a budget of 248). The dialog, its focus trap and scroll
  lock and the button's variants are now pinned beside React in `manualChunks`: 18 files,
  246.6 kB, less than before games.
- The realtime side stays single-instance: the rooms and the watcher count are in memory.
- Covered by `chess.test.ts` and `games.test.ts` (shared), `test/games.int-spec.ts` (the
  lifecycle, what is refused, visibility, draws, live clocks, the job, a rematch, blocks, the
  export, the socket), `games.test.tsx` (the list, playing by squares and by notation,
  promotion, looking back, watching) and Playwright (a live game to mate between two browsers
  while a third watches; axe on the list, the invitation and the board in both themes).
