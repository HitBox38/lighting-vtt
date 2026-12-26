import { useMemo } from "react";
import { useConvexAuth, useQueries, useQuery, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { withTokenMoves } from "@shared/index";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { readGuestPlayerToken } from "@/lib/playerSession";

type Result<T> = T | Error | undefined;

/** Wait for account authentication, unless this tab holds a guest proof for the scene: that is enough to read it. */
export function useSceneQuery(sceneId: string | null | undefined, playerId?: string | null) {
  const { isLoading } = useConvexAuth();
  const guestToken = sceneId && playerId ? readGuestPlayerToken(sceneId, playerId) : undefined;
  const args = useMemo(() => sceneId && (!isLoading || guestToken)
    ? { id: sceneId as Id<"scenes">, ...(playerId ? { playerId } : {}), ...(guestToken ? { guestToken } : {}) }
    : null, [sceneId, playerId, guestToken, isLoading]);

  // Token moves arrive by themselves, so a move does not send the whole scene again.
  const results = useQueries(useMemo((): RequestForQueries => {
    if (!args) return {};
    const { id, ...proof } = args;
    return {
      scene: { query: api.scenes.getById, args: { ...args, positions: false } },
      moves: { query: api.players.getTokenMoves, args: { sceneId: id, ...proof } },
    };
  }, [args]));
  const scene = results.scene as Result<FunctionReturnType<typeof api.scenes.getById>>;
  const moves = results.moves as Result<FunctionReturnType<typeof api.players.getTokenMoves>>;

  // An older server refuses these queries, for example after a rollback; it still has the whole scene.
  const refused = scene instanceof Error || moves instanceof Error;
  const wholeScene = useQuery(api.scenes.getById, args && refused ? args : "skip");

  const result = useMemo(() => {
    if (scene instanceof Error || moves instanceof Error) return wholeScene;
    // Without the moves the positions may be old, and autosave would store those.
    return scene && (moves === undefined ? undefined : withTokenMoves(scene, moves));
  }, [scene, moves, wholeScene]);
  // The proof can be out of date while the account still has access, so a refusal only counts once sign-in is known.
  return isLoading && result === null ? undefined : result;
}
