import { Check, ClipboardCopy, Link2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface ActiveInviteLinkProps {
  inviteUrl: string;
  copied: boolean;
  isPending: boolean;
  onCopy: () => void;
  onReset: () => void;
  onTurnOff: () => void;
}

export function ActiveInviteLink({
  inviteUrl,
  copied,
  isPending,
  onCopy,
  onReset,
  onTurnOff,
}: ActiveInviteLinkProps) {
  return (
    <div
      className={cn(
        "space-y-3 rounded-xl border p-4",
        "bg-linear-to-br from-emerald-500/5 via-transparent to-transparent",
      )}>
      <div className="flex items-center gap-2">
        <div className="flex size-7 items-center justify-center rounded-full bg-emerald-500/10">
          <Link2 className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        </div>
        <div>
          <Label className="text-xs font-semibold">Invite Link</Label>
          <p className="text-[10px] text-muted-foreground">Share with players to join</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Input
          readOnly
          value={inviteUrl}
          className="ph-no-capture h-9 bg-background/50 font-mono text-xs focus-visible:ring-emerald-500/50"
          onFocus={(event) => event.target.select()}
          aria-label="Invite link URL"
          autoComplete="off"
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              variant={copied ? "default" : "outline"}
              className={cn(
                "size-9 shrink-0 transition-colors duration-200",
                copied && "border-emerald-500 bg-emerald-500 hover:bg-emerald-600",
              )}
              onClick={onCopy}
              disabled={isPending}
              aria-label={copied ? "Copied to clipboard" : "Copy link"}>
              {copied ? (
                <Check className="size-4" aria-hidden="true" />
              ) : (
                <ClipboardCopy className="size-4" aria-hidden="true" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent className="text-xs">{copied ? "Copied!" : "Copy Link"}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              variant="outline"
              className="size-9 shrink-0"
              onClick={onReset}
              disabled={isPending}
              aria-label="Reset invite link">
              <RefreshCw className="size-4" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent className="max-w-[180px] text-center text-xs">
            Reset Link
            <span className="block text-muted-foreground">Makes a new link. The old one stops working.</span>
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Turning invites off or resetting stops this link for good. Players who already joined stay.
        </p>
        <Button size="xs" variant="outline" onClick={onTurnOff} disabled={isPending}>
          Turn off invites
        </Button>
      </div>
    </div>
  );
}
