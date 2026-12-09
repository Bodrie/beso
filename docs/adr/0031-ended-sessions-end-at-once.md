# 0031 – A session that ended is over at once: the access token is asked about its sign-in, and the sockets opened under it are cut

Date: 2026-12-09 · Status: Accepted · Amends: ADR 0003 (JWT + refresh cookies), ADR 0010 (the sessions amendment of 2026-10-20), ADR 0022 (`sid`)

## Context
The owner signed the desktop out from the phone (Settings → Sessions → "Sign out") and went to
the desktop: it was still signed in, and reloading did not change that.

It did what ADR 0010's amendment had decided. Ending a session deleted its refresh token and
nothing else: the device's access token is a signed JWT that nobody is asked about, so the
tab went on working until the token ran out, up to fifteen minutes later, and "nothing
disconnects its socket". The same held for the other devices after a password change, and
for every HTTP request of a member who had just been suspended or signed out everywhere
(their sockets were cut, their requests went through). Written down as a trade, it reads
badly from the other side: the row disappears from the list on the phone, the toast says
"That device was signed out", and the device is not. "Sign out that device" is what a member
presses when a laptop is lost; minutes are what the finder needs.

The list had a second fault. A session was named by the id of its refresh-token row, and that
row is replaced with every rotation. A list read before the other device's latest rotation
named a row that was already spent: deleting it answered 204, took away a token nobody could
use (and that reuse detection wanted to keep), and left the session as it was.

## Decision
- **An access token is good only while its sign-in is open.** A sign-in is the chain of
  refresh tokens one signing in started (`refresh_tokens.sign_in_id`, the token's `sid`,
  ADR 0022), and it is open while the chain has a live row: unrotated, unexpired, the row the
  sessions list shows. `AccessTokensService.verify` checks signature, issuer, expiry and shape
  as before and then asks `SignInsService.isOpen(sid)` (`tokens/sign-ins.service.ts`, one
  lookup on the indexed column). Both users of `verify` get it without doing anything: the
  global `AuthGuard` (a 401, which the web meets with one refresh, which is refused, which is
  the sign-in page) and the socket handshake (`Unauthorized`). A rotation claims the old row
  and writes the new one in one transaction, so an open sign-in always has a live row.
- **`sid` is required.** A token without one cannot be asked about and is refused. Tokens from
  before sign-ins had ids lived fifteen minutes and are long gone; `AuthUser.signInId` is a
  string now.
- **The sockets opened under a session end with it.** A socket remembers its sign-in
  (`socket.data.signInId`). On `SessionsEndedEvent` the gateway asks which of the member's
  sign-ins are still open (`SignInsService.openOf`) and disconnects the sockets of the others,
  the way `SessionsRevokedEvent` always did for all of them. This is what makes it happen
  "at once" for a tab nobody touches: the web answers a server disconnect with a refresh, the
  refresh is refused, and the tab shows the sign-in page. The caller's own sockets stay.
- **A session is named by its sign-in.** `GET /auth/sessions` answers `id: signInId`, which a
  rotation does not change, and `DELETE /auth/sessions/:id` deletes every row of that chain
  for the member (`RefreshTokensService.revokeOne`), rotated ones included, as a password
  change does for the other devices: nothing the device still holds can then set off reuse
  detection against the sessions that remain. 404 when the member has no such session.
- **It is one rule for every way a session ends**, because every one of them deletes the rows:
  a device signed out from another, a new password (the other devices), sign out everywhere,
  a password reset, a suspension, a deleted account, the theft response, and a plain sign-out
  (the other tabs of that browser). No path has an exception to remember.

**Not chosen.** A list in memory of the sign-ins that ended, kept for the life of a token,
costs no query, but it is lost with every restart (each release restarts the API, and the
ended session would be back for the rest of its minutes) and it is wrong the day a second API
container runs. A shorter access token narrows the window and multiplies the refreshes
without closing it. Cutting the sockets alone gets the tab to the sign-in page but leaves
the token good for whoever copied it.

## Consequences
- Every authenticated request and every handshake costs one more query, an index lookup that
  returns one id. Routes marked `@Public()` are not asked. The token is no longer enough by
  itself: with the database away an authenticated request is a 500 (it could do nothing
  useful before either), never a 401, so a database restart signs nobody out
  (`verify` lets that error through instead of answering "invalid").
- A suspended member's open tab now gets 401 (the session is over) where `GET /auth/me` used
  to answer `403 SUSPENDED`; the tab lands on the sign-in page, and signing in says
  `SUSPENDED` as before. The check in `me` stays, as a door that does not depend on another.
- ADR 0010's sentences "the device's access token runs out within fifteen minutes … and
  nothing disconnects its socket" and the same about a password change no longer hold.
- Tests: a token signed by hand needs the `sid` of a session that exists (`signInOf(token)` in
  `test/setup/sockets.ts`); unit tests hand `AccessTokensService` a `SignInsService` of their
  own. In Playwright every worker shares the stored sessions of alice, bob and carol: a spec
  that ended one of them would now end it for every worker at that moment (before, the
  others ran on for their fifteen minutes and nobody noticed), so such flows use a throwaway
  member, as `e2e/account-settings.spec.ts` does.
- Covered by `test/email-change.int-spec.ts` (the id survives a rotation, a list read before
  the rotation still ends the session, the fresh token is refused with the next request),
  `test/chat.int-spec.ts` (the ended device's sockets are cut and refused, the caller's stay;
  a password change; a sign-out), `test/admin.int-spec.ts` (suspension), the unit tests of the
  token service, the guard, the handshake and the gateway, and Playwright (the desktop is on
  the sign-in page without being touched, and stays there after a reload).
