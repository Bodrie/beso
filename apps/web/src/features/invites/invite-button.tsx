import { UserPlusIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InviteDialog } from './invite-dialog';

/** "Invite friends" on the member's own profile (F1). */
export function InviteButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" className={className} onClick={() => setOpen(true)}>
        <UserPlusIcon /> Invite friends
      </Button>
      <InviteDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
