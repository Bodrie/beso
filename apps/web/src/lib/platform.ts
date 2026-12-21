/**
 * What kind of device and browser this is, where the app has to behave differently: installing
 * and push on Apple's systems (ADR 0022). Small on purpose, since the shell's menu asks it.
 */

/** Opened as an installed app: Safari's own flag for a Home Screen app, the media query elsewhere. */
export function isStandalone(): boolean {
  if ('standalone' in navigator && navigator.standalone) return true;
  return window.matchMedia('(display-mode: standalone)').matches;
}

/** iPhone, iPod or iPad (which calls itself a Mac but has a touch screen): Safari underneath, whatever the browser. */
export function isAppleMobile(): boolean {
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/**
 * Safari 17 or later on a Mac, which adds a site to the Dock as an app. Chrome, Edge, Firefox and
 * Opera name Safari in their user agent too, so they are ruled out by name.
 */
export function isMacSafari(): boolean {
  const agent = navigator.userAgent;
  if (!/Macintosh/.test(agent) || navigator.maxTouchPoints > 1) return false;
  if (!/Safari\//.test(agent) || /Chrome|Chromium|Edg|Firefox|OPR/.test(agent)) return false;
  return Number(/Version\/(\d+)/.exec(agent)?.[1] ?? 0) >= 17;
}
