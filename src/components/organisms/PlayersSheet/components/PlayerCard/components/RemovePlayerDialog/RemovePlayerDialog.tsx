import { useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface RemovePlayerDialogProps {
  playerName: string;
  hasInviteLink: boolean;
  isRemoving: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: (resetInvite: boolean) => void;
}

export function RemovePlayerDialog({
  playerName,
  hasInviteLink,
  isRemoving,
  open,
  onOpenChange,
  onRemove,
}: RemovePlayerDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          openerRef.current = document.activeElement as HTMLElement | null;
          sheetRef.current = openerRef.current?.closest<HTMLElement>("[role=dialog]") ?? null;
          cancelRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // The opener disappears with the player's card after a removal.
          (openerRef.current?.isConnected ? openerRef.current : sheetRef.current)?.focus();
        }}>
        <DialogHeader>
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">
            Remove {playerName}?
          </DialogTitle>
          <DialogDescription>
            {hasInviteLink
              ? "They lose access to this scene now. Choose what happens to the invite link."
              : "They lose access to this scene now. Invites are off, so they cannot join again."}
          </DialogDescription>
        </DialogHeader>
        {hasInviteLink ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Button
                variant="destructive"
                className="w-full"
                onClick={() => onRemove(true)}
                disabled={isRemoving}
                aria-describedby="remove-player-reset">
                Remove and reset link
              </Button>
              <p id="remove-player-reset" className="text-xs text-muted-foreground">
                The old link stops working. Share the new one with anyone who still needs to join.
              </p>
            </div>
            <div className="space-y-1.5">
              <Button
                variant="outline"
                className="w-full"
                onClick={() => onRemove(false)}
                disabled={isRemoving}
                aria-describedby="remove-player-only">
                Just remove
              </Button>
              <p id="remove-player-only" className="text-xs text-muted-foreground">
                The link keeps working, so they can use it to join again.
              </p>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button
            ref={cancelRef}
            variant={hasInviteLink ? "ghost" : "outline"}
            onClick={() => onOpenChange(false)}
            disabled={isRemoving}>
            Cancel
          </Button>
          {hasInviteLink ? null : (
            <Button variant="destructive" onClick={() => onRemove(false)} disabled={isRemoving}>
              Remove player
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
