import { useEffect, useState } from "react";
import { useQuery } from "convex/react";

import { api } from "../../../../convex/_generated/api";
import { isDmRecentlySeen } from "@/pages/ScenePage/helpers";

/** Bookmarked scenes whose DM is online now. Rechecked on a timer, because a DM who leaves sends nothing. */
export function useOnlineScenes(clerkUserId: string | null): Set<string> {
  const presence = useQuery(api.players.getBookmarkPresence, clerkUserId ? { clerkUserId } : "skip");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const check = () => setNow(Date.now());
    check();
    const interval = setInterval(check, 10_000);
    return () => clearInterval(interval);
  }, [presence]);

  return new Set((presence ?? []).filter((row) => isDmRecentlySeen(row.lastSeen, now)).map((row) => row.sceneId));
}
