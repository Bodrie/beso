import { useSyncExternalStore } from 'react';
import { isAppleMobile, isMacSafari, isStandalone } from './platform';

/** Chromium's install offer, which the page may hold on to and show later (ADR 0022). */
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

const isInstallPrompt = (event: Event): event is InstallPromptEvent =>
  'prompt' in event && typeof event.prompt === 'function';

let offer: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

/**
 * Keeps the browser's install offer instead of its mini bar, so Settings and the account menu
 * can make it. Called once from `main.tsx`, before React mounts (the event can come early).
 */
export function captureInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    if (!isInstallPrompt(event)) return;
    event.preventDefault();
    offer = event;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    changed();
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * How this browser installs the app: `prompt` is Chromium's offer, which the page can make;
 * Safari has none, so on iPhone and iPad (`home-screen`, Share → Add to Home Screen) and on a Mac
 * (`dock`, File → Add to Dock) the member is shown the way. Null where there is no way, or the app
 * is already installed and open.
 */
export type InstallWay = 'prompt' | 'home-screen' | 'dock';

function manualWay(): Exclude<InstallWay, 'prompt'> | null {
  if (typeof window === 'undefined' || isStandalone()) return null;
  if (isAppleMobile()) return 'home-screen';
  return isMacSafari() ? 'dock' : null;
}

/** How the app can be installed here, and the way to accept Chromium's offer. */
export function useInstallPrompt(): { way: InstallWay | null; install: () => Promise<void> } {
  const offered = useSyncExternalStore(
    subscribe,
    () => offer !== null,
    () => false,
  );
  return {
    way: offered ? 'prompt' : manualWay(),
    install: async () => {
      const current = offer;
      if (!current) return;
      await current.prompt();
      await current.userChoice;
      // An offer is good for one prompt; the browser makes a new one if it wants to.
      offer = null;
      changed();
    },
  };
}
