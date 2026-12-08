# 0028 – Sign in with Google: the code flow on the API, an account found by Google's id, an existing account connected only by its owner

Date: 2026-12-08 · Status: Accepted · Plan: `IMPLEMENTATION_PLAN.md` §7a (R28)

## Context
Registration asks for an address, a name, a username and a password, then for a click in a
mail. Many people would rather press one button they know. "Sign in with Google" gives that:
Google tells us who is at the browser and which address it has verified for them.

It is also the classic way to lose accounts. The decisions are about where that happens:

- **Whose word counts for what.** Google vouches for a person at Google. It does not vouch
  that the person owns the account here that happens to have the same address.
- **Who finishes what somebody else started.** The round trip leaves our site and comes back
  with parameters in the address bar; anybody can send a victim a link that looks like the
  second half.
- **Accounts without a password.** Everything that confirms "it is really you" here asks for
  the password: a new address, a passkey, the deletion.
- **Taking an account back.** The reset link in the owner's inbox has to end with one way in
  (ADR 0027 decided that for passkeys).
- **Operating it.** It needs an OAuth client that only the owner can create, and a site
  without one must behave as if the feature did not exist.

## Decision
- **The authorization code flow with PKCE, run by the API.** The browser never holds a token
  of Google's. `GET /auth/google/start` redirects to Google with `state`, a PKCE challenge
  (S256), a `nonce`, the scope `openid email profile` and `prompt=select_account`;
  `GET /auth/google/callback` exchanges the code at Google's token endpoint with the client
  secret and the verifier. The ID token in that answer is read without checking its signature,
  as Google's documentation allows for a token received straight from its endpoint over TLS;
  its issuer, audience, expiry and nonce are checked. No Google library is added: it is two
  HTTPS requests (`google/google.client.ts`, behind the `GOOGLE_CLIENT` provider so tests
  replace Google whole).
- **A round trip belongs to the browser that started it.** `state`, the verifier, the nonce
  and what the trip is for ride in an httpOnly cookie (`google_oauth`, ten minutes, sent only
  to `/api/v1/auth/google`), sealed with an HMAC keyed from `JWT_SECRET`. The callback listens
  to nothing unless the cookie opens and its `state` equals the one in the address. Nothing is
  stored on the server, so it survives a restart and a second instance.
- **An account is found by Google's id for the person** (`sub`), never by the address:
  `identities(user_id, provider, subject, email)`, one Google account per member and one
  member per Google account. The address in the row is what Google said when it was connected,
  kept to show in Settings; a person who changes their Google address is still the same
  member.
- **Only addresses Google has verified.** `email_verified` false ends the trip with a
  sentence, whatever else is true.
- **Google's word never opens an account that exists.** When nobody is connected to that
  Google account and its address already has an account here, the answer is "sign in with
  your password, then connect Google in Settings". Connecting automatically would hand an
  account to whoever controls a Google account with that address, including an account
  registered here before the address was confirmed by its owner.
- **Connecting is done from inside, with the password.** `POST /auth/google/link { password }`
  (a wrong one is a field error) answers the address to send the browser to; the callback then
  connects the Google account to that member, and only if the browser still holds a session of
  that member (its refresh cookie is asked). It is the rule of ADR 0027: a session alone must
  not be able to add a way in. `DELETE /auth/google` disconnects; both mail a notice.
- **A new person gets an account at once.** A verified address nobody has here becomes an
  account: the name from Google, a username made from the address (`nina.new@…` →
  `nina_new`, `_2` when taken; the member changes it in the profile editor), confirmed from the
  start (Google did the confirming, so no waiting room and no mail), and **no password**. An
  invite link's code rides along (`?invite=`), so the inviter is followed as after any
  registration. The bot check is not asked: Google's own sign-in stands in for it.
- **No password yet.** `users.password_hash` is nullable and every "me" says `hasPassword`.
  Whatever confirms with the password answers "You have no password yet. Set one first" as a
  field error (`assertPassword`), signing in by address and password fails like a wrong
  password, and Settings → Password offers one button that mails the ordinary reset link,
  which sets the first password. Google cannot be disconnected from an account whose only way
  in it is.
- **A reset takes Google off again.** The mailed reset deletes the account's Google
  connection in its transaction, next to the passkeys, unless the account had no password
  until then (it is then the account Google made, and its owner is setting a first password).
  A change of password from inside a session keeps it.
- **Everything else is the password's door.** A sign-in goes through `AuthService.signInAs`:
  a suspended account stays shut, `ADMIN_EMAILS` applies, the session is the same cookies.
  The callback always ends on a page of the web app: `/` signed in, or `/login?google=<word>`
  / `/settings?google=<word>` with one of `GOOGLE_OUTCOMES`, for which the web has a sentence.
- **Off without a client.** With `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` unset (both or
  neither) the provider is null, `GET /auth/providers` says `google: false`, the web shows no
  button and no card, and the routes answer "not switched on". The redirect address
  registered with Google is `<WEB_URL>/api/v1/auth/google/callback`.
- **On the web.** "Continue with Google" is a plain link on the sign-in, register and join
  pages (shown when the server says so), so it costs the first paint a link and one small
  request. Settings has a Google card (connect with the password, the connected address,
  disconnect) where the server offers Google or one is still connected. The export names the
  connected account; the privacy notice says what Google tells us and what Google learns.

## Consequences
- Accounts without a password exist. They are whole accounts with one way in until their owner
  sets a password; the things that ask for a password send them there first. An account whose
  Google account is lost and which never set a password is recovered through the reset mail
  to its address, like any other.
- A member who resets their password connects Google again afterwards, as they add their
  passkeys again. Chosen on purpose, for the reason given in ADR 0027.
- A person with an account here who presses "Continue with Google" for the first time is told
  to sign in and connect it, once. That is one extra step, and it is what keeps an address
  typed by somebody else from becoming a key.
- Google learns that a person uses BeSo and when they sign in with it; we learn their address,
  name and Google's id for them, and ask for nothing else (no picture is fetched, no contacts,
  no offline access; no token of Google's is kept).
- The redirect address follows `WEB_URL`: the web app and the API share an origin (the web
  proxies `/api`), so the cookies of the round trip are first-party. Moving the site means
  adding the new address in Google's console.
- Tests need no Google: integration tests replace `GOOGLE_CLIENT` with a fake that hands out
  codes and checks the PKCE verifier; the ID token checks are unit tests; the web tests mock
  the API; Playwright runs with it off (the button must not be there).
- Not built: other providers (the `identities` table has a `provider` column for them),
  Google One Tap, taking the profile picture from Google, and letting an account live with
  neither a password nor another way in.
