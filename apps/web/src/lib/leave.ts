/**
 * Sends the browser to another site (Google's consent page, ADR 0028). A module of its own so
 * tests can stand in for it: jsdom's `location` cannot be replaced.
 */
export function leaveTo(url: string): void {
  window.location.assign(url);
}
