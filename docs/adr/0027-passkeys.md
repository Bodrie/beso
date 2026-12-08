# 0027 – Passkeys: a second way in beside the password, verified by the device, added only with the password

Date: 2026-12-08 · Status: Accepted · Plan: `IMPLEMENTATION_PLAN.md` §7a (R27)

## Context
A password was the only way into an account. Members type it on phones, reuse it, and can be
talked into typing it on a page that only looks like ours. A passkey is a key pair made by the
member's device or password manager for one site: the site keeps the public half, the device
signs a challenge with the private half after checking its user (a fingerprint, a face, a PIN),
and the browser refuses to use the key on any other address. Nothing secret is typed, sent or
stored on the server.

The plan asked for the two things a member notices: adding a passkey in Settings and signing
in with it from the sign-in page without typing a name. The decisions are about what surrounds
those two ceremonies:

- **Who we are to the device.** A passkey is bound to a "relying party", a host name. It
  must be the one members see, and it must not change by accident.
- **Who may add one.** A passkey is a way in that outlives sessions and password changes. A
  session that fell into other hands must not be able to mint one.
- **What it replaces.** If holding the unlocked device is enough, a passkey is weaker than the
  password it stands in for.
- **How an account is taken back.** The owner's last resort is the reset link in their inbox.
  It has to shut every other way in, including one somebody else added.
- **Challenges.** The API runs as one process today and may not tomorrow; a challenge kept in
  memory is lost on a restart and unknown to a second instance.

## Decision
- **The library, not our own checks.** `@simplewebauthn/server` makes the options and verifies
  the answers; `@simplewebauthn/browser` runs the browser's side. What is ours is listed below
  and nothing else.
- **The relying party is the web app's host.** `rpID` is the host of `WEB_URL`, the name is
  "BeSo", and an answer is accepted only from the origins the API already trusts (`WEB_URL`
  and `WEB_ORIGINS`). A passkey made at `social.example` works at `social.example` and nowhere
  else, which is the point, and also means that moving the site to another host leaves every
  passkey behind (RUNBOOK).
- **Both ceremonies require user verification.** Options ask for it and the API refuses an
  answer without it: the device has to have checked who is holding it. A bare security key
  without a PIN does not qualify; that is the price of letting a passkey stand in for the
  password. Credentials are asked to be discoverable (`residentKey: required`), so signing in
  starts with one button and no name.
- **Adding starts with the password.** `POST /auth/passkeys/options` takes `{ password }` and
  answers a wrong one as a field error before any challenge exists; the challenge it then hands
  out is bound to that member. `POST /auth/passkeys` takes the browser's answer and a name.
  Attestation is `none`: we do not judge what kind of device it is. At most ten per account;
  the same credential cannot be added twice, to anyone.
- **A challenge is a row, good for one answer.** `webauthn_challenges(challenge, user_id?,
  expires_at)`, five minutes. Verification consumes it with one `DELETE` that also checks whose
  it is (the member adding a passkey, or nobody for a sign-in), so a replayed answer, another
  member's challenge, a sign-in's challenge used to add a key and a late answer all fail the
  same way. The daily jobs remove what nobody answered.
- **Signing in is the password's door.** `POST /auth/passkeys/sign-in/options` (public) hands
  out a challenge with no list of credentials; `POST /auth/passkeys/sign-in` finds the passkey
  by the credential's id, verifies the signature against the stored public key, moves the
  signature counter (a counter that goes backwards is a cloned key and is refused), and calls
  `AuthService.signInAs`, which does what a password sign-in does once the member is known: a
  suspended account stays shut, an address on `ADMIN_EMAILS` becomes an admin, the session is
  the same cookies. Every failure is one answer, 401 "This passkey could not be used to sign
  in". The two routes take twenty requests a minute per address; there is no account to count
  against until one is named.
- **What is kept.** `passkeys(credential_id unique, public_key, counter, transports, synced,
  name, created_at, last_used_at)`. Responses carry the name, the dates and whether the passkey
  is synced by its provider, never the key. The export lists the same.
- **Taking an account back.** A password **reset** through the mailed link deletes every
  passkey of the account, in the transaction that sets the new password, next to ending every
  session. A password **change** from inside a session keeps them: the member is there and
  sees the list. Adding or removing a passkey mails a notice to the account's address, like a
  password change, with the way to a new password in it.
- **On the web.** Settings has a Passkeys card: the list (name, added, last used, "Synced"),
  "Add a passkey" (a name and the password, then the browser's own prompt) and "Remove" with a
  confirmation. The sign-in page shows "Sign in with a passkey" where the browser has WebAuthn
  at all. The ceremony code and its library are a chunk loaded on the press, since the sign-in
  page is the first paint; a prompt the member closes is not an error and says nothing.

## Consequences
- The password stays, and so does everything built on it (the reset, the email change, the
  account deletion's confirmation). A passkey is an addition; "passwordless accounts" would be
  a different decision with a different recovery story.
- A member who resets their password loses their passkeys and adds them again. That is a
  nuisance chosen on purpose: the reset is the one moment we cannot tell the owner from
  whoever else got in, and it must end with one way in.
- Losing a device does not lock anyone out (the password still works) and does not let its
  finder in (the device checks its user). A synced passkey is as safe as the account of the
  provider that syncs it; we show which ones are synced and leave that judgement to the member.
- The relying party follows `WEB_URL`. Changing the public host name orphans every passkey;
  the members sign in with their passwords and add new ones.
- Tests need no hardware: integration tests use a software authenticator with real ES256 keys
  and signatures (`test/setup/authenticator.ts`), so the library verifies them as it does in
  production; the web tests replace the browser library; Playwright drives Chromium's virtual
  authenticator through a whole add, sign-out and sign-in.
- Not built: the browser's autofill prompt ("conditional UI"), renaming a passkey (remove it
  and add it again), requiring a passkey as a second factor, and signing in on another device
  by QR code beyond what browsers and password managers do on their own.
