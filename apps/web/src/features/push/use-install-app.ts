import { useState } from 'react';
import { type InstallWay, useInstallPrompt } from '@/lib/install-prompt';

/**
 * Installing the app from a menu item or a button: the browser's own prompt where it offers one
 * (Chromium), otherwise Safari's steps, since Safari gives a page no way to install itself.
 * Render `<InstallHelp way={help} onClose={closeHelp} />` beside the control.
 */
export function useInstallApp(): {
  available: boolean;
  start: () => void;
  help: Exclude<InstallWay, 'prompt'> | null;
  closeHelp: () => void;
} {
  const { way, install } = useInstallPrompt();
  const [helping, setHelping] = useState(false);
  return {
    available: way !== null,
    start: () => {
      if (way === 'prompt') void install();
      else setHelping(true);
    },
    help: helping && way !== 'prompt' ? way : null,
    closeHelp: () => setHelping(false),
  };
}
