import { EllipsisIcon, ShareIcon, SquarePlusIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { InstallWay } from '@/lib/install-prompt';

type InstallHelpDialogProps = {
  way: Exclude<InstallWay, 'prompt'>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** A system glyph inside a sentence; the words beside it name it. */
const glyph = 'mx-0.5 inline size-4 align-text-bottom';

const SIGN_IN_AGAIN =
  'Open BeSo from there. It may ask you to sign in once more: the app keeps its own sign-in.';

const HELP: Record<
  InstallHelpDialogProps['way'],
  { title: string; description: string; steps: ReactNode[] }
> = {
  'home-screen': {
    title: 'Add BeSo to your Home Screen',
    description:
      'iPhone and iPad install web apps from the Share menu. BeSo then opens from your Home Screen in a window of its own, and can send you notifications.',
    steps: [
      <>
        Tap <strong>Share</strong> <ShareIcon className={glyph} aria-hidden="true" />. In Safari it
        may be behind the <strong>More</strong> button{' '}
        <EllipsisIcon className={glyph} aria-hidden="true" />.
      </>,
      <>
        Choose <strong>Add to Home Screen</strong>{' '}
        <SquarePlusIcon className={glyph} aria-hidden="true" />. Scroll down the list if you do not
        see it.
      </>,
      <>
        If you see <strong>Open as Web App</strong>, leave it on. Then tap <strong>Add</strong>.
      </>,
      SIGN_IN_AGAIN,
    ],
  },
  dock: {
    title: 'Add BeSo to your Dock',
    description:
      'Safari installs web apps from its File menu. BeSo then opens from the Dock in a window of its own.',
    steps: [
      <>
        In the menu bar, choose <strong>File</strong>, then <strong>Add to Dock</strong>.
      </>,
      <>
        Click <strong>Add</strong>.
      </>,
      SIGN_IN_AGAIN,
    ],
  },
};

/**
 * The steps for installing the app where the browser cannot be asked to (ADR 0022): Safari on
 * iPhone, iPad and the Mac installs a site only from its own menus.
 */
export function InstallHelpDialog({ way, open, onOpenChange }: InstallHelpDialogProps) {
  const help = HELP[way];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{help.title}</DialogTitle>
          <DialogDescription>{help.description}</DialogDescription>
        </DialogHeader>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          {help.steps.map((step, index) => (
            // The steps never change order.
            // oxlint-disable-next-line react/no-array-index-key
            <li key={index}>{step}</li>
          ))}
        </ol>
        <DialogFooter>
          <DialogClose asChild>
            <Button>Got it</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
