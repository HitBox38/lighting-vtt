import { useMemo } from "react";
import { useConvexAuth, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { readGuestPlayerToken } from "@/lib/playerSession";

/** The tiles of the scene's map. Asked together with the scene, so waiting for both takes one round trip. */
export function useMapTiles(sceneId: string | null | undefined, playerId?: string | null) {
  const { isLoading } = useConvexAuth();
  const guestToken = sceneId && playerId ? readGuestPlayerToken(sceneId, playerId) : undefined;
  const { tiles } = useQueries(useMemo((): RequestForQueries => sceneId && (!isLoading || guestToken) ? {
    tiles: {
      query: api.mapTiles.get,
      args: { sceneId: sceneId as Id<"scenes">, ...(playerId ? { playerId } : {}), ...(guestToken ? { guestToken } : {}) },
    },
  } : {}, [sceneId, playerId, guestToken, isLoading])) as { tiles?: FunctionReturnType<typeof api.mapTiles.get> | Error };
  // An older server does not know this query, for example after a rollback; the original map always works.
  return tiles instanceof Error ? null : tiles;
}
