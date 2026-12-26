import { useEffect, useState } from "react";
import { useConvexAuth, useQuery } from "convex/react";

import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { readGuestPlayerToken } from "@/lib/playerSession";
import { isDmRecentlySeen } from "@/pages/ScenePage/helpers";

/** DM presence for the remote player's HUD, kept apart from the scene so heartbeats stay small. */
export function useDmOnline(sceneId: string | null, playerId: string | null) {
  const { isLoading } = useConvexAuth();
  const guestToken = sceneId && playerId ? readGuestPlayerToken(sceneId, playerId) : undefined;
  const dmLastSeenTimestamp = useQuery(api.players.getDmLastSeen, sceneId && playerId && (!isLoading || guestToken) ? {
    sceneId: sceneId as Id<"scenes">,
    playerId,
    guestToken,
  } : "skip");
  const [dmOnline, setDmOnline] = useState(false);

  useEffect(() => {
    const check = () => {
      setDmOnline(isDmRecentlySeen(dmLastSeenTimestamp, Date.now()));
    };
    check();
    const interval = setInterval(check, 10_000);
    return () => clearInterval(interval);
  }, [dmLastSeenTimestamp]);

  return dmOnline;
}
