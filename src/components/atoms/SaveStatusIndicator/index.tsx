import { CheckCircle2, CloudOff, Loader2 } from "lucide-react";

import type { SaveStatus } from "@/components/atoms/SaveStatusIndicator/types";
import { cn } from "@/lib/utils";

interface SaveStatusIndicatorProps {
  status: SaveStatus;
  className?: string;
}

const statusContent = (status: Exclude<SaveStatus, "idle">) => {
  switch (status) {
    case "saving":
      return (
        <>
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          <span className="text-muted-foreground">Saving…</span>
        </>
      );
    case "saved":
      return (
        <>
          <CheckCircle2 className="h-4 w-4 text-success" />
          <span className="text-success">Saved</span>
        </>
      );
    case "error":
      return (
        <>
          <CloudOff className="h-4 w-4 text-destructive" />
          <span className="text-destructive">Save failed</span>
        </>
      );
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
};

export function SaveStatusIndicator({ status, className }: SaveStatusIndicatorProps) {
  if (status === "idle") {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("flex items-center gap-1.5 px-2 text-sm whitespace-nowrap", className)}>
      {statusContent(status)}
    </div>
  );
}
