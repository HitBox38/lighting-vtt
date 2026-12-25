import { useEffect, useState } from "react";
import { useQuery } from "convex/react";

import { api } from "../../../../convex/_generated/api";

/**
 * Bookmarked scenes whose DM is online now, or undefined while loading. A DM who
 * leaves sends nothing, so each scene expires unless another heartbeat arrives.
 */
export function useOnlineScenes(clerkUserId: string | null): Set<string> | undefined {
  const presence = useQuery(api.players.getBookmarkPresence, clerkUserId ? { clerkUserId } : "skip");
  const [expired, setExpired] = useState<{ presence: typeof presence; sceneIds: string[] }>({ presence: undefined, sceneIds: [] });

  useEffect(() => {
    const timers = (presence ?? []).filter((row) => row.onlineForMs > 0).map((row) => setTimeout(() => {
      setExpired((previous) => ({ presence, sceneIds: [...(previous.presence === presence ? previous.sceneIds : []), row.sceneId] }));
    }, row.onlineForMs));
    return () => timers.forEach(clearTimeout);
  }, [presence]);

  if (!presence) return undefined;
  const gone = expired.presence === presence ? expired.sceneIds : [];
  return new Set(presence.filter((row) => row.onlineForMs > 0 && !gone.includes(row.sceneId)).map((row) => row.sceneId));
}
