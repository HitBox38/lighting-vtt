import { useConvexAuth, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { readGuestPlayerToken } from "@/lib/playerSession";

/** Wait for account authentication, unless this tab holds a guest proof for the scene: that is enough to read it. */
export function useSceneQuery(sceneId: string | null | undefined, playerId?: string | null) {
  const { isLoading } = useConvexAuth();
  const guestToken = sceneId && playerId ? readGuestPlayerToken(sceneId, playerId) : undefined;
  const scene = useQuery(api.scenes.getById, sceneId && (!isLoading || guestToken) ? {
    id: sceneId as Id<"scenes">,
    playerId: playerId ?? undefined,
    guestToken,
  } : "skip");
  // The proof can be out of date while the account still has access, so a refusal only counts once sign-in is known.
  return isLoading && scene === null ? undefined : scene;
}
