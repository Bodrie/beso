/**
 * Fails the build when the JavaScript needed for the first paint grows past the budget.
 * The initial set is what dist/index.html loads up front (the module entry plus its
 * modulepreloads); lazily loaded route and feature chunks are not counted.
 */
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// 240 → 245 (B1, mentions), 245 → 250 (B3b: the thread's message menu and confirm dialog share
// the dropdown and alert-dialog primitives with the shell, which the bundler now splits into
// their own chunks; the extra is chunk overhead, not first-paint code), 250 → 252 (C2, comment
// threads: the fold, the nested list and the reply composer live in the comments section, which
// the feed's card renders on demand but which shares every primitive with the card, so splitting
// it off only added chunk overhead; measured 250.1 kB after D1 + C2. E1's zod/mini build of
// `@beso/shared` is the planned way back under 250), 252 → 256 (R3, the logo: the wordmark is
// the owner's reference logotype traced into outlines, `scripts/wordmark.json`, about 3 kB gz
// in the header's chunk; a trace from a sharper original would be smaller; measured 254.7 kB),
// 256 → 258 (D2, richer posts: the card's picture grid, the composer's several uploads and the
// viewer's entry point are on the feed's first paint, the viewer itself loads on demand;
// measured 256.2 kB), 258 → 259 (F2a, achievements: the catalogue is an entry of its own,
// `@beso/shared/achievements`, loaded only by the badge screens; what stays on the first paint is
// the settings keys, the actor-less notification, the push handler and two lazy entry points,
// about 0.5 kB, plus the bundler re-splitting zod, Radix and one icon into chunks of their own
// now that lazy badge screens share them, about 0.9 kB; measured 258.6 kB, E1 still the way back).
// R4 gave some back: the wordmark is drawn as a few stroked paths instead of the traced outlines
// and the header lost its symbol; measured 255.7 kB (from 258.8), the budget stays where it is.
// Since then R5 (send a post, 256.4), F3 (polls: the card's poll and the composer's toggle, the
// editor lazy; 258.0) and R6 (pinning in the post menu and the card's "Pinned" line, double tap
// to like on the card; 259.0) filled it: 259 → 260. E1's zod/mini build (≈ 25 kB) is overdue
// and is the way back before the next slice that touches the feed's first paint.
// 260 → 261 (R12, voice messages: the recorder, the encoder and the player are all lazy chat
// code, but the shared schemas ride on the first paint, and the voice note's shape, the send
// input's two new refinements and the upload limits are about 0.3 kB gz there; measured 260.1 kB).
// R14 (several pictures in a chat message) left the budget alone: the pile and the strip are
// lazy chat code, the send input's key list rides on the first paint; measured 260.4 kB.
// R15 (readable validation messages, the password rules) left it alone too, with nothing to
// spare: the rules, the wording helpers and zod's fallback map are shared schema code, about
// 0.5 kB gz on the first paint (the checklist itself is a lazy chunk); measured 260.96 kB, 42
// bytes under. The next change to the shared schemas needs E1 first.
// R16 (the sign-in poster) gave 0.5 kB back: the brand panel's copy, its three feature rows and
// the wordmark's second variant left the layout, and the poster that replaced them is a static
// picture placed by the stylesheet; measured 260.46 kB.
// R19 to R21 (2026-12-04) left it alone and used up what was left: who liked a post is a lazy
// page with fetchers of its own (260.7), "Follow back" and the profile's extras are a label and
// a query key (260.8), and the feed's "New posts" is a lazy chunk whose only part on the first
// paint is the flag a push sets and a feed read clears; measured 260.91 kB, 96 bytes under.
// The next slice that puts anything on Home needs E1 first, or a raise with its reason here.
// R22 (muting a chat) fitted with 32 bytes to spare: `muted` in the conversation's schema, the
// unread total's exception and the provider's one check are on the first paint (64 bytes), the
// toggle, the search and their fetchers are lazy chat code; measured 260.97 kB.
// 261 → 262 (R23, chat privacy: three account preferences in the shared settings schema and
// its patch, `canMessage` on the public profile and the online card's line for a member who
// hid their status are on the first paint, about 0.13 kB; the settings controls, the picker's
// and the profile's handling are lazy; measured 261.09 kB). The budget moved because there was
// nothing left to move into: every recent slice already keeps its screens lazy, and what
// remains on the first paint is schema. E1 (`zod/mini`, about 25 kB) is the way back.
// R24 (pins and search in a chat) is lazy chat code but for `pinnedMessageId`, two system
// line types and their wording; measured 261.13 kB.
// R25 (grouped notifications, a switch per kind): the kind of every notification type, the
// group key and the folding of a pushed notification into its item are on the first paint
// with the bell, about 0.33 kB; the sentence and the switches are lazy; measured 261.46 kB.
// R26 (link cards): the card's shape in the post schema, the push that brings it to the author
// and its frame on the post while the chunk loads are on the first paint, about 0.21 kB; the
// card itself is a lazy chunk; measured 261.67 kB, 0.33 under.
// 262 → 263 (C4, private accounts): `isPrivate` and `requestedByMe` on every public profile,
// `followersOnly` on every post, the follow route's answer and two notification types are
// shared schema, and the follow button's third state ("Requested") with the hook that settles
// it, the lock on a followers-only post and what a pushed answer refreshes are on the feed and
// in the right bar; about 0.6 kB together. The requests page, the closed profile, the settings
// switch and their fetchers are lazy; measured 262.34 kB. As with R23 there was nothing left
// to move out: E1 (`zod/mini`) remains the way back.
// F8 (stories) is lazy from the row on Home to the viewer, the composer and their schemas (an
// entry of their own, `@beso/shared/stories`); what rides on the first paint is the upload kind,
// the report target, the story a chat message cites and its send-input field, the query keys
// and Home's lazy mount, about 0.2 kB; measured 262.56 kB, 0.44 under.
// 263 → 262 (R27, passkeys). The sign-in page gained one button and a hook that loads the
// ceremony and its library on the press, about 0.1 kB; but the new lazy chunk made the bundler
// cut TanStack Query's core into one more initial file (+0.4 kB of glue, 262.97 kB). Query is
// now a chunk of its own in `vite.config.ts`, like the React runtime: 22 initial files instead
// of 26 and 261.31 kB, so the budget comes back down.
// R28 (sign in with Google) left it alone: `hasPassword` and `google` on every "me" and the
// shared schemas of the round trip are on the first paint, about 0.2 kB; the sign-in page's
// button, its question to the server and the sentence for a failed round trip are one lazy
// chunk (the button waits for the server's answer anyway), and the Settings card with its
// fetchers (`lib/api/google.ts`) is lazy too; measured 261.56 kB. With the button on the page
// itself it was 262.08 kB.
// 262 → 248 (E1, 2026-12-09, ADR 0030): the shared schemas and the web's own are written for
// `zod/mini`. The classic build hangs every method on every schema, so the whole library rode
// on the first paint whatever the schemas used (25.4 kB gz); the mini build is the functions
// they call (10.7 kB). Measured 247.0 kB, 14.6 less than before. The plan's "about 25 kB" was
// the size of the classic chunk, not the difference. The budget comes down with it so the gain
// is not spent unnoticed. A jump of about 15 kB here means the classic build is back: the lint
// rule keeps `from 'zod'` out of the web and the shared package, a dependency could still
// bring it.
const BUDGET_KB = Number(process.env.BUNDLE_BUDGET_KB ?? 248);
const dist = path.resolve(import.meta.dirname, '../dist');
const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
const initial = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map(
  (match) => match[1],
);

let total = 0;
const rows = initial.map((file) => {
  const gz = gzipSync(readFileSync(path.join(dist, file))).length;
  total += gz;
  return `  ${file}  ${(gz / 1024).toFixed(1)} kB gz`;
});
console.log(
  `Initial JavaScript (${initial.length} files): ${(total / 1024).toFixed(1)} kB gz, budget ${BUDGET_KB} kB`,
);
console.log(rows.join('\n'));
if (total > BUDGET_KB * 1024) {
  console.error(
    `Bundle budget exceeded by ${((total - BUDGET_KB * 1024) / 1024).toFixed(1)} kB gz`,
  );
  process.exit(1);
}
