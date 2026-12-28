import { Loader2, LogIn } from "lucide-react";

import { Button } from "@/components/ui/button";

interface AlreadyJoinedPanelProps {
  isJoining: boolean;
  error: string | null;
  onRejoin: () => void;
  onForgetGuest?: () => void;
}

export function AlreadyJoinedPanel({ isJoining, error, onRejoin, onForgetGuest }: AlreadyJoinedPanelProps) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {onForgetGuest
          ? "Rejoin with your assigned tokens and turn. Your previous tab will disconnect."
          : "You've already joined this scene. Click below to rejoin."}
      </p>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Button className="w-full" disabled={isJoining} onClick={onRejoin}>
        {isJoining ? (
          <Loader2 className="mr-2 size-4 animate-spin" />
        ) : (
          <LogIn className="mr-2 size-4" />
        )}
        Rejoin Scene
      </Button>
      {onForgetGuest && (
        <div className="space-y-2">
          <Button className="w-full" variant="outline" disabled={isJoining} onClick={onForgetGuest}>
            Forget this seat on this browser
          </Button>
          <p className="text-xs text-muted-foreground">
            The seat and its assigned tokens stay on the table until the DM removes the player.
          </p>
        </div>
      )}
    </div>
  );
}
