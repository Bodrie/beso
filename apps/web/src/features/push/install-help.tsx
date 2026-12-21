import { Suspense, lazy } from 'react';
import type { InstallWay } from '@/lib/install-prompt';

// The account menu is in the first paint; the steps load when someone asks for them.
const InstallHelpDialog = lazy(async () => ({
  default: (await import('./install-help-dialog')).InstallHelpDialog,
}));

type InstallHelpProps = { way: Exclude<InstallWay, 'prompt'> | null; onClose: () => void };

/** Safari's steps for installing the app (`useInstallApp`); nothing while none were asked for. */
export function InstallHelp({ way, onClose }: InstallHelpProps) {
  if (!way) return null;
  return (
    <Suspense fallback={null}>
      <InstallHelpDialog way={way} open onOpenChange={(open) => (open ? undefined : onClose())} />
    </Suspense>
  );
}
