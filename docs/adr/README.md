# Architecture Decision Records

Short records of decisions that shape the rebuild. The full reasoning and the alternatives live in
[`../REBUILD_PLAN.md`](../REBUILD_PLAN.md); each ADR links to the relevant section.

| # | Decision | Status |
|---|---|---|
| [0001](0001-monorepo-pnpm-turborepo.md) | pnpm workspace + Turborepo monorepo | Accepted |
| [0002](0002-backend-nestjs-prisma-postgresql.md) | NestJS + Prisma + PostgreSQL backend | Accepted |
| [0003](0003-auth-jwt-refresh-cookies.md) | Access JWT + rotating refresh token in httpOnly cookies | Accepted (amended by 0011; by 0031: the access token is asked about its session) |
| [0004](0004-frontend-vite-react-tailwind.md) | Vite + React 19 + Tailwind/shadcn frontend | Accepted |
| [0005](0005-testing-vitest-playwright.md) | Vitest everywhere, Playwright for end-to-end | Accepted |
| [0006](0006-hosting-cloudflare-tunnel-pull-deploy.md) | Self-hosted box behind Cloudflare Tunnel, pull-based releases | Accepted (amended by 0011; release mechanics superseded by 0018) |
| [0007](0007-typescript-6-then-7.md) | TypeScript 6 now, 7 when tooling allows | Accepted |
| [0008](0008-linting-oxlint-prettier.md) | oxlint (type-aware) + Prettier | Accepted |
| [0009](0009-conversations-and-read-marks.md) | Conversations as records, read state per member | Accepted |
| [0010](0010-email-verification-and-password-reset.md) | Transactional email, verified addresses, password reset | Accepted (amended by 0011; amended 2026-10-20: email change and sessions; how a session ends: 0031) |
| [0011](0011-pre-release-hardening.md) | Pre-release hardening: ending sessions, verification links, mail limits, release gate | Accepted |
| [0012](0012-account-lifecycle.md) | Account lifecycle: JSON export of everything, deletion that erases (with conversation tidy-up and counter fixes); Turnstile bot check on registration; retention (unconfirmed accounts, tokens, abandoned uploads) by daily jobs | Accepted (amended 2026-10-20) |
| [0013](0013-text-entities.md) | Text entities: one shared parser for mentions, hashtags and links; entities stored at save time | Accepted |
| [0014](0014-search-in-postgres.md) | Post pages (`/p/:id`) and full-text search in PostgreSQL (generated tsvector, `websearch_to_tsquery`) | Accepted |
| [0015](0015-notifications.md) | Notifications: rows written from domain events, one per (recipient, type, actor, subject), read marks, pushed over the chat socket | Accepted |
| [0016](0016-moderation.md) | Moderation: blocks that cut both ways (one `VisibilityService` for every list), mutes for oneself, reports by target id; admins from `ADMIN_EMAILS`, the role in the token, a reports queue with suspension and an audit trail | Accepted |
| [0017](0017-feed-items.md) | Feed items: plain reposts as pointers, quotes as posts, the feed a union with one row per post at its newest occurrence | Accepted |
| [0018](0018-migrations-image-and-updater.md) | Migrations in a one-shot `beso-migrate` image (the API image loses the Prisma CLI); `update.sh` pulls only our images, all or nothing, and applies only what changed, migrating on its own first | Accepted |
| [0019](0019-response-contracts.md) | Every JSON response parsed with its shared schema (`@ZodResponse` + the global serializer; a mismatch is a logged 500); OpenAPI 3.1 with response schemas | Accepted |
| [0021](0021-achievements.md) | Achievements: definitions in shared as an entry of their own, evaluation by counting (never tallies), earned is earned, a silent backfill for existing members, actor-less `ACHIEVEMENT_EARNED` notifications (not pushed), a profile tab and a Getting started card; amended for Recognition, Community, Hidden and the member's time zone (local time with `Intl`, set from the device) | Accepted (amended 2026-10-22) |
| [0022](0022-web-push.md) | Web push tied to the sign-in it was made under (`sid` in the access token, devices dropped when sessions end), only known push services, the tab first and the service worker otherwise, detached sending; installable app (manifest, icons, install offer) | Accepted |
| [0023](0023-emoji-picker.md) | Emoji picker: frimousse (headless, virtualised) over Emojibase data served as build assets, glyphs the browser cannot draw hidden, no picker on coarse pointers (the keyboard's own panel), recently used in `localStorage` | Accepted |
| [0024](0024-link-cards.md) | Link cards: the API reads the page of a post's first link after the save (one cached row per address, the picture copied to our storage), behind an address guard in three layers (the text, the connection's own name lookup, every redirect); the card names the host, never `og:site_name`; `LINK_PREVIEWS`, off in production unless set | Accepted |
| [0025](0025-private-accounts.md) | Private accounts: `users.is_private`, a request before the follow (`follow_requests`; accept, decline, take back), one rule for who reads a post (`closedIds` in the visibility lists, `canRead`, 404 by id), no repost or quote of a private post, the past read through the rule, nothing leaking through activities, notifications or tag counts | Accepted |
| [0026](0026-stories.md) | Stories: a picture or words on a ground for a day (no video), cleared by the frequent job with the row kept for the badges, read by the rule for posts (`canRead`), the row above the feed for the people one follows, viewers for the author alone, answered as a chat message that cites the story, reportable, schemas in `@beso/shared/stories` | Accepted |
| [0027](0027-passkeys.md) | Passkeys beside the password (`@simplewebauthn`): the relying party is `WEB_URL`'s host, user verification required, adding one starts with the password, challenges are single-use rows, a sign-in goes through the password's door (`signInAs`), a reset by mail removes every passkey, notices by mail | Accepted |
| [0028](0028-google-sign-in.md) | Sign in with Google: the code flow with PKCE on the API (state in a sealed cookie, nothing stored), verified addresses only, an account found by Google's id, an existing account never connected from outside (only by its owner, with the password), a new person gets a password-less account (`hasPassword`), a reset by mail disconnects Google, off without `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` | Accepted |
| [0029](0029-audit-fixes-2026-11.md) | Fixes from the security audit of 2026-11-19: a password reset ends in the ordinary sign-in (none for a suspended member), a new password cancels a waiting change of address, a confirmed change spends the links mailed to the old one, the online list is per viewer across blocks, socket rate limits outlive a reconnect, a comment the lists leave out is not there by its id, only confirmed accounts are suggested and found | Accepted |
| [0030](0030-zod-mini-schemas.md) | The shared schemas and the web's own are written for `zod/mini` (functions, no chained methods), one source and one build; the API keeps classic zod for schemas of its own and installs zod's English wording at start; `from 'zod'` is refused by the linter in the web and the shared package; first paint 261.6 → 247.0 kB, budget 248 | Accepted |
| [0031](0031-ended-sessions-end-at-once.md) | A session that ended is over at once: an access token is good only while its sign-in has a live refresh token (`SignInsService`, asked by `AccessTokensService.verify` for the guard and the handshake), the sockets opened under an ended session are cut, a session is named by its sign-in so a list read before a rotation still ends it; one rule for a device signed out from another, a new password, a suspension and every other way a session ends | Accepted |

Template: Context → Decision → Consequences. Supersede rather than edit once a decision has shipped.
