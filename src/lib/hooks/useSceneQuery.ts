import { useMemo } from "react";
import { useConvexAuth, useQueries, useQuery, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { withTokenMoves } from "@shared/index";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { readGuestPlayerToken } from "@/lib/playerSession";

type Result<T> = T | Error | undefined;

/**
 * Wait for account authentication, unless this tab holds a guest proof for the scene: that is enough to read it.
 * Without a player link, `presets` is empty unless `withPresets` is set. Set it only until they are loaded:
 * it makes the server read the scene twice on every change.
 */
export function useSceneQuery(sceneId: string | null | undefined, playerId?: string | null, withPresets = false) {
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
      scene: { query: api.scenes.getById, args: { ...args, positions: false, ...(playerId ? {} : { presets: false }) } },
      moves: { query: api.players.getTokenMoves, args: { sceneId: id, ...proof } },
    };
  }, [args, playerId]));
  const scene = results.scene as Result<FunctionReturnType<typeof api.scenes.getById>>;
  const moves = results.moves as Result<FunctionReturnType<typeof api.players.getTokenMoves>>;
  // Asked together with the scene, and no longer once it turns out that the caller is not its creator.
  const asksPresets = withPresets && (scene === undefined || (scene !== null && "isCreator" in scene && scene.isCreator));
  const presets = useQueries(useMemo((): RequestForQueries => args && asksPresets
    ? { presets: { query: api.scenes.getPresets, args: { id: args.id } } }
    : {}, [args, asksPresets])).presets as Result<FunctionReturnType<typeof api.scenes.getPresets>>;

  // An older server refuses these queries, for example after a rollback; it still has the whole scene.
  const refused = scene instanceof Error || moves instanceof Error || presets instanceof Error;
  const wholeScene = useQuery(api.scenes.getById, args && refused ? args : "skip");

  const found = useMemo(() => {
    if (scene instanceof Error || moves instanceof Error || presets instanceof Error) return wholeScene;
    if (withPresets && scene?.isCreator && !presets) return undefined;
    // Without the moves the positions may be old, and autosave would store those.
    return scene && (moves === undefined ? undefined : withTokenMoves(presets ? { ...scene, presets } : scene, moves));
  }, [scene, moves, presets, withPresets, wholeScene]);
  // The proof can be out of date while the account still has access, so a refusal only counts once sign-in is known.
  return isLoading && found === null ? undefined : found;
}
