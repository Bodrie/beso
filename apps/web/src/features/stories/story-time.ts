/**
 * Whether a story's day is still on (ADR 0026). A tab may hold a story longer than it lasts:
 * whatever draws one asks here first, so it leaves the screen when its time comes.
 */
export function stillShowing(expiresAt: string, now = Date.now()): boolean {
  return Date.parse(expiresAt) > now;
}
