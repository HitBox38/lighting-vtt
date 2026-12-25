import { Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

interface PlayersSheetTriggerProps {
  playerCount: number;
  activeCount: number;
}

export function PlayersSheetTrigger({ playerCount, activeCount }: PlayersSheetTriggerProps) {
  return (
    <SheetTrigger asChild>
      <Button size="sm" variant="ghost" title="Manage players and invites">
        <Users className="size-4" aria-hidden="true" />
        <span>Players</span>
        {playerCount > 0 ? (
          <Badge
            variant="secondary"
            className={cn(
              "h-4 px-1.5 py-0 text-[10px] font-semibold tabular-nums",
              activeCount > 0 && "bg-amber-500/20 text-warning",
            )}>
            {playerCount}
          </Badge>
        ) : null}
      </Button>
    </SheetTrigger>
  );
}
