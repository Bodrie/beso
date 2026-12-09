/**
 * Every session of a member ended (sign out everywhere, password reset, reuse detection,
 * suspension, account deletion): the gateway closes their sockets.
 */
export class SessionsRevokedEvent {
  static readonly EVENT = 'sessions.revoked';
  constructor(readonly userId: string) {}
}

/**
 * Some of a member's sessions ended (a sign-out, "sign out this device", a password change,
 * and everything `SessionsRevokedEvent` stands for): what belonged to them goes as well, the
 * push subscriptions made under them (ADR 0022) and the sockets opened under them (ADR 0031).
 * The rows are gone when it is emitted, so a listener finds out which by asking what is left.
 */
export class SessionsEndedEvent {
  static readonly EVENT = 'sessions.ended';
  constructor(readonly userId: string) {}
}
